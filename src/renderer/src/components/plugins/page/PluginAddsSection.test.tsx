// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginMarketplaceHostInstallPreview } from '../../../../../preload/api/plugins/plugin-host-api'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { parsePluginManifest } from '../../../../../shared/plugins/manifest/plugin-manifest'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'
import { useAppStore } from '@/store'
import { PluginAddsSection } from './PluginAddsSection'

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => 'darwin'
}))

const actionId = pluginCommandKeybindingActionId('example.test-runner', 'run')

type TestKeybinding = { command: string; key: string; when?: 'global' | 'workspace' }

function previewWith(keybindings: TestKeybinding[]): PluginMarketplaceHostInstallPreview {
  const parsed = parsePluginManifest({
    manifestVersion: 2,
    execution: 'declarative',
    id: 'test-runner',
    name: 'Test Runner',
    publisher: 'example',
    version: '1.0.0',
    engines: { orca: '>=1.4.245' },
    contributes: {
      commands: [{ id: 'run', title: 'Run tests', action: 'view.tasks' }],
      keybindings
    }
  })
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return {
    marketplaceSourceId: 'community',
    marketplaceName: 'Example Catalog',
    marketplaceOwner: 'example',
    marketplaceCommit: 'c1',
    pluginKey: 'example.test-runner',
    source: { kind: 'git', url: 'https://example.invalid/catalog.git', ref: 'main' },
    resolvedCommit: 'a'.repeat(40),
    contentHash: 'e'.repeat(64),
    consentFingerprint: 'f',
    manifest: parsed.manifest,
    official: false,
    bundled: false
  }
}

/** Installed entries are host-projected, so their declared scopes need not pass manifest validation. */
function renderInstalled(
  keybindings: PluginHostListEntry['commands'][number]['keybindings']
): void {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { plugins: { getInstalledManifest: async () => null } }
  })
  const plugin: PluginHostListEntry = {
    pluginKey: 'example.test-runner',
    consentFingerprint: 'f',
    name: 'Test Runner',
    version: '1.0.0',
    publisher: 'example',
    description: 'Runs tests.',
    status: 'disabled',
    execution: 'declarative',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [
      {
        id: 'run',
        title: 'Run tests',
        context: 'global',
        handler: { type: 'built-in', action: 'view.tasks' },
        keybindings
      }
    ],
    hasWorker: false,
    restarts: 0
  }
  render(
    <PluginAddsSection
      plugin={plugin}
      preview={null}
      summary={undefined}
      themePreview={undefined}
      types={[]}
      onOpenShortcuts={() => undefined}
    />
  )
}

function renderAdds(keybindings: TestKeybinding[]): void {
  render(
    <PluginAddsSection
      plugin={null}
      preview={previewWith(keybindings)}
      summary={undefined}
      themePreview={undefined}
      types={[]}
      onOpenShortcuts={() => undefined}
    />
  )
}

describe('PluginAddsSection command shortcut warning', () => {
  afterEach(() => {
    cleanup()
    useAppStore.setState({ keybindings: {} })
  })

  it('warns when a second declared chord replaces the bot group room shortcut', () => {
    renderAdds([
      { command: 'run', key: 'Mod+Shift+P' },
      { command: 'run', key: 'Mod+Alt+N' }
    ])
    expect(screen.getByText(/Replaces your shortcut for/)).toBeTruthy()
    expect(screen.getByText(/New thread in bot group room/)).toBeTruthy()
  })

  it('warns for a saved override on a command with no declared chord', () => {
    useAppStore.setState({ keybindings: { [actionId]: ['Mod+Alt+N'] } })
    renderAdds([])
    expect(screen.getByText(/New thread in bot group room/)).toBeTruthy()
  })

  it('stays quiet with an empty override and no declared chord', () => {
    useAppStore.setState({ keybindings: { [actionId]: [] } })
    renderAdds([])
    expect(screen.queryByText(/Replaces your shortcut for/)).toBeNull()
  })

  it('labels the scope of the shown override chord, not the first declared one', () => {
    useAppStore.setState({ keybindings: { [actionId]: ['Mod+Alt+J'] } })
    renderInstalled([
      { key: 'Mod+Alt+Q', when: 'workspace' },
      { key: 'Mod+Alt+J', when: 'global' }
    ])
    expect(screen.queryByText('Only in a workspace')).toBeNull()
    expect(screen.getByText('Command')).toBeTruthy()
  })

  it('shows the workspace label when the shown override chord is workspace-scoped', () => {
    useAppStore.setState({ keybindings: { [actionId]: ['Mod+Alt+J'] } })
    renderInstalled([
      { key: 'Mod+Alt+Q', when: 'global' },
      { key: 'Mod+Alt+J', when: 'workspace' }
    ])
    expect(screen.getByText('Only in a workspace')).toBeTruthy()
  })
})
