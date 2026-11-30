import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import { areFloatingWorkspaceShortcutsActive } from '../../../shared/settings/floating-workspace-cohort'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { installFloatingWorkspaceKeybindingSync } from '../../keybindings/floating-workspace-keybinding-sync'
import { KeybindingService } from '../../keybindings/keybinding-service'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginCommandRegistry } from './plugin-command-registry'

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

const inertAlias = plugin(
  'maximizer',
  { id: 'max', title: 'Maximize', action: 'floatingWorkspace.maximize' },
  'Mod+Alt+K'
)
const unrelated = plugin(
  'sidebar',
  { id: 'side', title: 'Sidebar', action: 'sidebar.left.toggle' },
  'Mod+Alt+K'
)

describe('plugin command chords while the floating workspace is inactive', () => {
  it('does not fault an unrelated plugin that shares a chord with an inert floating alias', () => {
    const registry = new PluginCommandRegistry()
    registry.reconcile([inertAlias, unrelated], () => true, {}, 'darwin', false)
    expect(registry.error(unrelated.pluginKey)).toBeNull()
    expect(registry.list().map((command) => command.id)).toContain('side')

    registry.reconcile([inertAlias, unrelated], () => true, {}, 'darwin', true)
    expect(registry.error(unrelated.pluginKey)).toMatch(/conflicts with another plugin/)
  })

  it('keeps plugin chords on the committed snapshot after a failed enable and subsequent disable', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-plugin-chords-'))
    try {
      let settings = {
        ...getDefaultPersistedState(homePath).settings,
        floatingWorkspaceInSettings: true,
        floatingTerminalEnabled: false
      }
      const changes = new EventEmitter<{
        changed: [Partial<GlobalSettings>, GlobalSettings]
      }>()
      const keybindings = new KeybindingService({
        homePath,
        platform: 'darwin',
        getFloatingWorkspaceShortcutsActive: () => areFloatingWorkspaceShortcutsActive(settings)
      })
      const registry = new PluginCommandRegistry()
      const reconcile = () =>
        registry.reconcile(
          [inertAlias, unrelated],
          () => true,
          keybindings.getOverrides(),
          'darwin',
          keybindings.committedFloatingWorkspaceShortcutsActive()
        )
      installFloatingWorkspaceKeybindingSync({
        store: {
          onSettingsChanged: (listener) => {
            changes.on('changed', listener)
            return () => changes.off('changed', listener)
          }
        },
        keybindings,
        broadcast: () => {},
        onChanged: reconcile
      })
      const setEnabled = (enabled: boolean) => {
        settings = { ...settings, floatingTerminalEnabled: enabled }
        changes.emit('changed', { floatingTerminalEnabled: enabled }, settings)
      }
      reconcile()
      vi.spyOn(keybindings, 'reload').mockImplementationOnce(() => {
        throw new Error('keybindings unavailable')
      })
      setEnabled(true)
      expect(keybindings.committedFloatingWorkspaceShortcutsActive()).toBe(false)
      expect(registry.error(unrelated.pluginKey)).toBeNull()

      setEnabled(false)
      expect(registry.list().map((command) => command.id)).toEqual(['side'])
      expect(registry.error(unrelated.pluginKey)).toBeNull()

      setEnabled(true)
      expect(registry.error(unrelated.pluginKey)).toMatch(/conflicts with another plugin/)
      setEnabled(false)
      expect(registry.list().map((command) => command.id)).toEqual(['side'])
      expect(registry.error(unrelated.pluginKey)).toBeNull()
    } finally {
      rmSync(homePath, { recursive: true, force: true })
    }
  })
})
