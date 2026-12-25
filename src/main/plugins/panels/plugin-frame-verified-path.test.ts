import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginFrameKey, pluginFrameUrl } from '../../../shared/plugins/frames/plugin-frame-guest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
import { resolvePluginModuleSpecifier } from './frame-serving/plugin-frame-module-resolution'
import { createPluginSourceModuleCompiler } from './frame-serving/plugin-frame-module-transform'
import { createPluginFrameRequestHandler } from './plugin-frame-protocol'
import { transpilePluginSource } from './source-transpilation/plugin-source-transpiler'

const roots: string[] = []
const frameKey = pluginFrameKey('samples.demo')

async function installedPlugin(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'orca-plugin-frame-path-'))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }
  const tree = await hashPluginTree(root)
  if (!tree.ok) {
    throw new Error(tree.error)
  }
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    id: 'demo',
    publisher: 'samples',
    name: 'Demo',
    version: '1.0.0',
    engines: { orca: '>=1.0.0' },
    pluginApi: 1,
    capabilities: []
  })
  const handle = createPluginFrameRequestHandler(
    {
      findApprovedPluginByFrameKey: () => ({
        pluginKey: 'samples.demo',
        rootDir: root,
        manifest,
        consentFingerprint: 'approved',
        contentHash: tree.hash,
        isDev: false
      }),
      compileSourceModule: createPluginSourceModuleCompiler({
        transpile: async (path, source) => transpilePluginSource(path, source)
      })
    },
    frameKey
  )
  return { root, get: (path: string) => handle(new Request(pluginFrameUrl(frameKey, path))) }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// Why probe once: case and normalization rules differ per volume, not only per OS.
describe('installed plugin files asked for under another spelling', () => {
  it('serves a file only when the disk opens it, checked byte for byte with its JS type', async () => {
    const { root, get } = await installedPlugin({
      'lib/Helpers.js': 'export default 1\n',
      [`lib/${'café'.normalize('NFD')}.js`]: 'export default 2\n',
      // One file or two, depending on the volume.
      'Twin.js': 'export default 3\n',
      'twin.js': 'export default 4\n'
    })
    const caseInsensitive = existsSync(join(root, 'lib', 'helpers.js'))
    const nfcInsensitive = existsSync(join(root, 'lib', `${'café'.normalize('NFC')}.js`))

    const cases: readonly [string, number, string | null][] = [
      ['lib/Helpers.js', 200, 'export default 1\n'],
      [
        'lib/helpers.js',
        caseInsensitive ? 200 : 404,
        caseInsensitive ? 'export default 1\n' : null
      ],
      [
        'LIB/HELPERS.JS',
        caseInsensitive ? 200 : 404,
        caseInsensitive ? 'export default 1\n' : null
      ],
      [
        `lib/${'café'.normalize('NFC')}.js`,
        nfcInsensitive ? 200 : 404,
        nfcInsensitive ? 'export default 2\n' : null
      ],
      ['Twin.js', 200, caseInsensitive ? 'export default 4\n' : 'export default 3\n'],
      ['twin.js', 200, 'export default 4\n'],
      ['TWIN.js', caseInsensitive ? 200 : 404, caseInsensitive ? 'export default 4\n' : null]
    ]
    for (const [path, status, body] of cases) {
      const response = await get(path)
      expect(response.status, path).toBe(status)
      if (body !== null) {
        expect(response.headers.get('content-type'), path).toBe('text/javascript; charset=utf-8')
        expect(await response.text(), path).toBe(body)
      }
    }
    await writeFile(join(root, 'lib', 'Helpers.js'), 'export default 5\n')
    expect((await get('lib/Helpers.js')).status).toBe(404)
    expect((await get('lib/helpers.js')).status).toBe(404)
  })

  it('resolves a source import to the verified spelling, after every listed name', async () => {
    const { root, get } = await installedPlugin({
      'alias.ts': "import './helpers'\n",
      'listed.ts': "import './Utils'\n",
      'Helpers.ts': 'export default 1\n',
      'Utils.js': 'export default 2\n',
      'utils.ts': 'export default 3\n'
    })
    const caseInsensitive = existsSync(join(root, 'helpers.ts'))
    expect(await (await get('alias.ts')).text()).toContain(
      caseInsensitive ? './Helpers.ts' : 'no such file in the plugin'
    )
    expect(await (await get('listed.ts')).text()).toContain('./Utils.js')
  })

  it('rewrites an alias import to the canonical verified path while keeping listed names first', async () => {
    const aliasOnly = await resolvePluginModuleSpecifier(
      'app/main.ts',
      './helpers',
      async () => false,
      async (candidate) => (candidate === 'app/helpers.ts' ? 'app/Helpers.ts' : null)
    )
    expect(aliasOnly).toEqual({ kind: 'rewrite', specifier: './Helpers.ts' })

    const listedWins = await resolvePluginModuleSpecifier(
      'main.ts',
      './Utils',
      async (candidate) => candidate === 'Utils.js',
      async (candidate) => (candidate === 'Utils.ts' ? 'utils.ts' : null)
    )
    expect(listedWins).toEqual({ kind: 'rewrite', specifier: './Utils.js' })
  })

  it('resolves an extensionless import whose basename contains a dot', async () => {
    const dotted = await resolvePluginModuleSpecifier(
      'src/panel.tsx',
      './panel.types',
      async (candidate) => candidate === 'src/panel.types.ts'
    )
    expect(dotted).toEqual({ kind: 'rewrite', specifier: './panel.types.ts' })
  })

  it('resolves trailing-slash and dot-directory imports only to directory index files', async () => {
    const files = new Set([
      'src/api.client.ts',
      'src/api.client/index.ts',
      'src/foo.ts',
      'src/foo/index.ts'
    ])
    const exists = async (candidate: string) => files.has(candidate)

    expect(await resolvePluginModuleSpecifier('src/panel.tsx', './api.client/', exists)).toEqual({
      kind: 'rewrite',
      specifier: './api.client/index.ts'
    })
    expect(await resolvePluginModuleSpecifier('src/panel.tsx', './api.client/.', exists)).toEqual({
      kind: 'rewrite',
      specifier: './api.client/index.ts'
    })
    expect(await resolvePluginModuleSpecifier('src/panel.tsx', './foo/', exists)).toEqual({
      kind: 'rewrite',
      specifier: './foo/index.ts'
    })
    expect(await resolvePluginModuleSpecifier('src/panel.tsx', './api.client', exists)).toEqual({
      kind: 'rewrite',
      specifier: './api.client.ts'
    })
    expect(
      await resolvePluginModuleSpecifier(
        'src/panel.tsx',
        './api.client/',
        async (candidate) => candidate === 'src/api.client.ts'
      )
    ).toMatchObject({ kind: 'refuse' })
  })

  it('refuses internal symlinks and unverified files created after tree verification', async () => {
    const { root, get } = await installedPlugin({
      'entry.ts': "import './evil'\n",
      'data.txt': 'export default 1\n',
      'lib/Helpers.js': 'export default 2\n'
    })
    // Prime the verification cache before tampering with the tree on disk.
    expect((await get('lib/Helpers.js')).status).toBe(200)

    await symlink(
      join(root, 'lib'),
      join(root, 'fake'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await writeFile(join(root, 'unverified.js'), 'export default 3\n')
    expect((await get('fake/Helpers.js')).status).toBe(404)
    expect((await get('unverified.js')).status).toBe(404)

    try {
      await symlink(join(root, 'data.txt'), join(root, 'evil.js'))
      await symlink(join(root, 'data.txt'), join(root, 'evil.ts'))
    } catch (error) {
      // Unprivileged Windows hosts without Developer Mode reject file symlink creation with EPERM.
      if (
        process.platform === 'win32' &&
        error instanceof Error &&
        'code' in error &&
        error.code === 'EPERM'
      ) {
        return
      }
      throw error
    }

    expect((await get('evil.js')).status).toBe(404)
    expect(await (await get('entry.ts')).text()).toContain('no such file in the plugin')
  })
})
