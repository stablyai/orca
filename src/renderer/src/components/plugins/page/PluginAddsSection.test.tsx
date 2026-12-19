// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginMarketplaceHostInstallPreview } from '../../../../../preload/api/plugins/plugin-host-api'
import { parsePluginManifest } from '../../../../../shared/plugins/manifest/plugin-manifest'
import { pluginCommandKeybindingActionId } from '../../../../../shared/plugins/contributions/plugin-command-actions'
import { useAppStore } from '@/store'
import { PluginAddsSection } from './PluginAddsSection'

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => 'darwin'
}))

const actionId = pluginCommandKeybindingActionId('example.test-runner', 'run')

function previewWith(
  keybindings: { command: string; key: string }[]
): PluginMarketplaceHostInstallPreview {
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

function renderAdds(keybindings: { command: string; key: string }[]): void {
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
})
