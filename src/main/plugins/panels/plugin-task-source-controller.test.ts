import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parsePluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import { PLUGIN_TASK_SOURCES_SINCE } from '../../../shared/plugins/manifest/plugin-schema-field-docs'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginPanelController } from './plugin-panel-controller'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

async function createPluginFixture(): Promise<ValidDiscoveredPlugin> {
  const rootDir = await mkdtemp(join(tmpdir(), 'orca-task-source-'))
  tempDirs.push(rootDir)
  await writeFile(join(rootDir, 'panel.html'), '<h1>Sidebar Panel</h1>', 'utf8')
  await writeFile(join(rootDir, 'task-source.html'), '<h1>Gongfeng MRs</h1>', 'utf8')
  await writeFile(join(rootDir, 'declarative.mjs'), 'export default () => null', 'utf8')

  const parsed = parsePluginManifest({
    manifestVersion: 2,
    id: 'gongfeng',
    name: 'Gongfeng',
    version: '1.0.0',
    execution: 'sandboxed-ui',
    engines: { orca: `>=${PLUGIN_TASK_SOURCES_SINCE}` },
    contributes: {
      panels: [{ id: 'shared-id', title: 'Sidebar', entry: 'panel.html' }],
      taskSources: [
        { id: 'shared-id', title: 'Gongfeng HTML', entry: 'task-source.html' },
        {
          id: 'declarative-mrs',
          title: 'Gongfeng Declarative',
          entry: 'declarative.mjs',
          ui: 'components'
        }
      ]
    }
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return {
    pluginKey: 'local.gongfeng',
    rootDir,
    isDev: true,
    contentHash: null,
    consentFingerprint: 'fp-1',
    manifest: { ...parsed.manifest, publisher: 'local' }
  }
}

describe('PluginPanelController task source sessions', () => {
  it('opens html and declarative taskSources without colliding with panel ids', async () => {
    let approved: ValidDiscoveredPlugin | null = await createPluginFixture()
    const controller = new PluginPanelController({
      resolveApprovedPlugin: (key) => (approved?.pluginKey === key ? approved : null),
      contentVerifier: { verify: async () => undefined },
      executeHostCall: async () => ({ ok: true, value: { ok: true } }),
      log: () => () => undefined
    })

    const panelEntry = await controller.open('win-1', 'local.gongfeng', 'shared-id')
    const taskHtmlEntry = await controller.openTaskSource('win-1', 'local.gongfeng', 'shared-id')
    const taskDeclarativeEntry = await controller.openTaskSource(
      'win-1',
      'local.gongfeng',
      'declarative-mrs'
    )

    expect(panelEntry?.html).toContain('Sidebar Panel')
    expect(taskHtmlEntry?.html).toContain('Gongfeng MRs')
    expect(panelEntry?.sessionToken).not.toBe(taskHtmlEntry?.sessionToken)

    expect(taskDeclarativeEntry?.ui).toBe('components')
    expect(controller.componentsPanelPlugin('win-1', taskDeclarativeEntry!.sessionToken)).toBe(
      'local.gongfeng'
    )
    expect(controller.componentsPanelPlugin('win-1', taskHtmlEntry!.sessionToken)).toBeNull()

    // Revoking approval invalidates the session on subsequent host calls.
    approved = null
    const outcome = await controller.execute('win-1', {
      sessionToken: taskHtmlEntry!.sessionToken,
      action: 'plugin.request',
      params: { method: 'listMRs' }
    })
    expect(outcome).toEqual({
      ok: false,
      code: 'unavailable',
      error: 'panel session is no longer available'
    })
  })
})
