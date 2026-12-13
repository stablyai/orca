import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { pluginFrameKey, pluginFrameUrl } from '../../../shared/plugins/frames/plugin-frame-guest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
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

// Why ask the disk: case and normalization rules differ per volume, not only per OS.
describe('installed plugin files asked for under another spelling', () => {
  it('serves a file exactly when the disk opens it, still checked byte for byte', async () => {
    const { root, get } = await installedPlugin({
      'lib/Helpers.js': 'export default 1\n',
      [`lib/${'café'.normalize('NFD')}.js`]: 'export default 2\n',
      // One file or two, depending on the volume.
      'Twin.js': 'export default 3\n',
      'twin.js': 'export default 4\n'
    })
    const asked = [
      'lib/helpers.js',
      'LIB/HELPERS.JS',
      `lib/${'café'.normalize('NFC')}.js`,
      'Twin.js',
      'twin.js',
      'TWIN.js'
    ]
    for (const path of asked) {
      expect((await get(path)).status, path).toBe(existsSync(join(root, path)) ? 200 : 404)
    }
    await writeFile(join(root, 'lib', 'Helpers.js'), 'export default 5\n')
    expect((await get('lib/helpers.js')).status).toBe(404)
  })

  it('resolves a source import under another spelling, after every listed name', async () => {
    const { root, get } = await installedPlugin({
      'alias.ts': "import './helpers'\n",
      'listed.ts': "import './Utils'\n",
      'Helpers.ts': 'export default 1\n',
      'Utils.js': 'export default 2\n',
      'utils.ts': 'export default 3\n'
    })
    expect(await (await get('alias.ts')).text()).toContain(
      existsSync(join(root, 'helpers.ts')) ? './helpers.ts' : 'no such file in the plugin'
    )
    expect(await (await get('listed.ts')).text()).toContain('./Utils.js')
  })
})
