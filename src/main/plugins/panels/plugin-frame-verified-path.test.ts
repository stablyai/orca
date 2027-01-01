import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginFrameKey, pluginFrameUrl } from '#shared/plugins/frames/plugin-frame-guest'
import { pluginManifestSchema } from '#shared/plugins/manifest/plugin-manifest'
import { PluginDesktopState } from '../plugin-desktop-snapshot'
import { hashPluginTree } from '../artifacts/plugin-content-hash'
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
  const state = new PluginDesktopState()
  state.replace({
    blocked: [],
    runnable: [],
    commands: [],
    languages: [],
    approved: [
      {
        revision: tree.hash,
        plugin: {
          pluginKey: 'samples.demo',
          rootDir: root,
          manifest,
          consentFingerprint: 'approved',
          contentHash: tree.hash,
          isDev: false
        }
      }
    ]
  })
  const handle = createPluginFrameRequestHandler(
    {
      findApprovedPluginByFrameKey: () =>
        state.available() ? state.findApprovedPlugin('samples.demo') : null,
      compileSourceModule: createPluginSourceModuleCompiler({
        transpile: async (path, source) => transpilePluginSource(path, source)
      })
    },
    frameKey
  )
  return { state, root, get: (path: string) => handle(new Request(pluginFrameUrl(frameKey, path))) }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

it('refuses a cached guest file after the replacement core starts with plugins off', async () => {
  const { state, get } = await installedPlugin({ 'app.js': 'export default 1' })
  expect((await get('app.js')).status).toBe(200)
  state.disconnect()
  expect((await get('app.js')).status).toBe(404)
  state.replace({ approved: [], blocked: [], runnable: [], commands: [], languages: [] })
  expect((await get('app.js')).status).toBe(404)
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
