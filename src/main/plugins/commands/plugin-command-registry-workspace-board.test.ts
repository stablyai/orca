import { describe, expect, it, vi } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { PluginContentVerifier } from '../artifacts/plugin-content-integrity'
import {
  createPluginContentPacks,
  PluginContentPackRegistry
} from '../contributions/plugin-content-pack-registry'
import type { PluginServiceOptions } from '../plugin-service-options'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginCommandRegistry } from './plugin-command-registry'

// These fixtures have no tree on disk; the content-identity check is not what this file tests.
vi.mock('../artifacts/plugin-declarative-content-integrity', () => ({
  verifyDeclarativePluginContent: async () => {}
}))

function plugin(
  id: string,
  command: { id: string; title: string; action?: string },
  key: string
): ValidDiscoveredPlugin {
  const manifest = pluginManifestSchema.parse({
    manifestVersion: 1,
    id,
    publisher: 'samples',
    name: id,
    version: '1.0.0',
    engines: { orca: '>=1.4.160' },
    pluginApi: 1,
    capabilities: [],
    contributes: { commands: [command], keybindings: [{ command: command.id, key }] }
  })
  return {
    pluginKey: `samples.${id}`,
    rootDir: `/plugins/samples.${id}`,
    manifest,
    consentFingerprint: id,
    contentHash: id,
    isDev: false
  }
}

const boardAlias = plugin(
  'board',
  { id: 'board', title: 'Board', action: 'workspace.openBoard' },
  'Mod+Alt+K'
)
const unrelated = plugin(
  'sidebar',
  { id: 'side', title: 'Sidebar', action: 'sidebar.left.toggle' },
  'Mod+Alt+K'
)

describe('plugin board aliases on a profile without the Workspace board', () => {
  it('own no chord, so an unrelated plugin sharing it is not conflicted out', () => {
    const registry = new PluginCommandRegistry()
    registry.reconcile([boardAlias, unrelated], () => true, {}, 'darwin', false, false)
    expect(registry.error(unrelated.pluginKey)).toBeNull()
    expect(registry.error(boardAlias.pluginKey)).toBeNull()
    expect(registry.list().map((command) => command.id)).toEqual(['side'])

    // Control: where the board exists, the alias owns its chord and the two plugins conflict.
    registry.reconcile([boardAlias, unrelated], () => true, {}, 'darwin', false, true)
    expect(registry.error(unrelated.pluginKey)).toMatch(/conflicts with another plugin/)
    expect(registry.error(boardAlias.pluginKey)).toMatch(/conflicts with another plugin/)
  })

  it('never exclude a whole plugin from content families over that chord', async () => {
    let boardAvailable = false
    const packs = new PluginContentPackRegistry(
      new PluginContentVerifier(),
      () => false,
      null,
      () => false,
      () => boardAvailable
    )
    await packs.reconcile([boardAlias, unrelated], () => true)
    expect(packs.error(unrelated.pluginKey)).toBeNull()
    expect(packs.error(boardAlias.pluginKey)).toBeNull()
    expect(packs.commands.list().map((command) => command.id)).toEqual(['side'])

    boardAvailable = true
    await packs.reconcile([boardAlias, unrelated], () => true)
    expect(packs.error(unrelated.pluginKey)).toMatch(/conflicts with another plugin/)
  })

  it('fails open in production wiring: only an explicit false drops board aliases', async () => {
    const packsWith = (options: Partial<PluginServiceOptions>): PluginContentPackRegistry =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createPluginContentPacks reads only these optional members.
      createPluginContentPacks(new PluginContentVerifier(), options as PluginServiceOptions)
    const unset = packsWith({})
    await unset.reconcile([boardAlias, unrelated], () => true)
    expect(unset.error(unrelated.pluginKey)).toMatch(/conflicts with another plugin/)

    const newProfile = packsWith({ getWorkspaceBoardAvailable: () => false })
    await newProfile.reconcile([boardAlias, unrelated], () => true)
    expect(newProfile.error(unrelated.pluginKey)).toBeNull()
    expect(newProfile.commands.list().map((command) => command.id)).toEqual(['side'])
  })
})
