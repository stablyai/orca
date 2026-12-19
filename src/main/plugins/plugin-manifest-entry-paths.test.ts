import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { buildPluginDeclarativeHostBody } from '../../shared/plugins/frames/plugin-declarative-host-document'
import { parsePluginFrameUrl, pluginFrameUrl } from '../../shared/plugins/frames/plugin-frame-guest'
import { parsePluginManifest } from '../../shared/plugins/manifest/plugin-manifest'
import { validatePluginHostCalls } from './artifacts/plugin-host-call-validation'
import { createPluginFrameRequestHandler } from './panels/plugin-frame-protocol'
import { checkPluginEditorEntry } from './testing/plugin-editor-static-check'

const frameKey = '0123456789abcdef'
const panelEntry = 'panels\\main %.tsx'
const editorEntry = 'editors\\index.ts'
const parsed = parsePluginManifest({
  manifestVersion: 2,
  execution: 'sandboxed-ui',
  id: 'entry-paths',
  name: 'Entry Paths',
  version: '1.0.0',
  engines: { orca: '>=1.4.300' },
  pluginApi: 1,
  capabilities: [],
  contributes: {
    panels: [{ id: 'panel', title: 'Panel', entry: panelEntry, ui: 'components' }],
    customEditors: [{ id: 'editor', title: 'Editor', entry: editorEntry, extensions: ['.draw'] }]
  }
})
if (!parsed.ok) {
  throw new Error(JSON.stringify(parsed))
}
const manifest = parsed.manifest

let rootDir: string
beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'orca-plugin-entry-paths-'))
})
afterEach(async () => {
  await rm(rootDir, { recursive: true, force: true })
})

it('round-trips a components entry through the frame URL', () => {
  const body = buildPluginDeclarativeHostBody(panelEntry)
  const entry = body.match(/runtime\.boot\(await import\("([^"]+)"\)\)/)?.[1]
  const origin = `orca-plugin-frame://${frameKey}`
  expect(parsePluginFrameUrl(`${origin}${entry}`)?.segments).toEqual(['panels', 'main %.tsx'])
})

it('finds host calls in modules relative to the manifest entry directory', async () => {
  await mkdir(join(rootDir, 'panels'))
  await writeFile(
    join(rootDir, 'panels', 'main %.tsx'),
    "import './helper.js'\nimport '../../ignored.js'"
  )
  await writeFile(join(rootDir, 'panels', 'helper.js'), "orca.host.call('workspace.missingHelper')")
  await writeFile(join(rootDir, 'ignored.js'), "orca.host.call('workspace.missingIgnored')")

  const { errors } = await validatePluginHostCalls(rootDir, manifest)
  expect(errors.map((error) => error.split(':')[0])).toEqual(['panels/helper.js'])
})

it('checks sibling editor imports and refuses an import above the plugin root', async () => {
  await mkdir(join(rootDir, 'editors'))
  await writeFile(
    join(rootDir, 'editors', 'index.ts'),
    "import './helper.js'\nimport '../../outside.js'"
  )
  await writeFile(join(rootDir, 'editors', 'helper.js'), 'export {}')

  const { files, issues } = await checkPluginEditorEntry(rootDir, editorEntry)
  expect(files).toEqual(['editors/helper.js', 'editors/index.ts'])
  expect(issues).toEqual([
    expect.objectContaining({
      code: 'editor_import',
      message: expect.stringContaining('outside the plugin')
    })
  ])
})

it('serves a backslash-declared TypeScript editor as a frame document', async () => {
  await mkdir(join(rootDir, 'editors'))
  await writeFile(join(rootDir, 'editors', 'index.ts'), 'export {}')
  const serve = createPluginFrameRequestHandler(
    {
      findApprovedPluginByFrameKey: () => ({
        rootDir,
        manifest,
        pluginKey: 'test.entry-paths',
        consentFingerprint: '',
        contentHash: null,
        isDev: true
      })
    },
    frameKey
  )

  const response = await serve(new Request(pluginFrameUrl(frameKey, editorEntry)))
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
})
