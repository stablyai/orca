import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { KeybindingService } from './keybinding-service'
import { readKeybindingFile, writeKeybindingOverride } from './keybinding-file'

it('keeps a saved chord that a built-in default claims later, and the default loses only that chord', () => {
  const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
  onTestFinished(() => rmSync(homePath, { recursive: true, force: true }))
  const service = new KeybindingService({
    homePath,
    platform: 'linux',
    getLegacyOverrides: () => ({
      'worktree.navigateDown': ['Mod+Shift+ArrowDown', 'Mod+Alt+ArrowDown'],
      'view.tasks': ['Mod+Alt+Minus'],
      'sidebar.checks.toggle': ['Mod+Alt+Shift+Y'],
      'dashboard.toggle': ['Mod+Alt+Shift+Y']
    })
  })
  const written = readFileSync(service.getPath(), 'utf8')

  const { overrides, diagnostics } = service.getSnapshot()

  expect(overrides).toEqual({
    'worktree.navigateDown': ['Mod+Shift+ArrowDown', 'Mod+Alt+ArrowDown'],
    'botItem.next': [],
    'view.tasks': ['Mod+Alt+Minus'],
    'worktree.history.back': ['Mod+Alt+ArrowLeft']
  })
  expect(diagnostics.map(({ actionIds }) => actionIds?.toSorted())).toEqual([
    ['dashboard.toggle', 'sidebar.checks.toggle']
  ])
  expect(readFileSync(service.getPath(), 'utf8')).toBe(written)

  service.setActionBindings('worktree.navigateDown', ['Mod+Alt+ArrowDown'])
  expect(() => service.setActionBindings('worktree.navigateUp', ['Mod+Alt+ArrowUp'])).toThrow(
    'Ctrl+Alt+↑ conflicts with another shortcut (Previous item).'
  )
})

it('gives a default its chord back while the saved rival is switched off', () => {
  const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
  onTestFinished(() => rmSync(homePath, { recursive: true, force: true }))
  let dashboardOn = false
  const service = new KeybindingService({
    homePath,
    platform: 'linux',
    getLegacyOverrides: () => ({ 'dashboard.toggle': ['Mod+Alt+ArrowDown'] }),
    getUnavailableActionIds: () => (dashboardOn ? [] : ['dashboard.toggle'])
  })
  const saved = { 'dashboard.toggle': ['Mod+Alt+ArrowDown'] }

  expect(service.getSnapshot().overrides).toEqual(saved)
  expect(() => service.setActionBindings('worktree.navigateDown', ['Mod+Alt+ArrowDown'])).toThrow(
    'Ctrl+Alt+↓ conflicts with other shortcuts (Toggle Agent Dashboard, Next item).'
  )

  dashboardOn = true
  expect(service.reloadForInactiveActions()?.overrides).toEqual({ ...saved, 'botItem.next': [] })
  expect(service.reloadForInactiveActions()).toBeNull()

  dashboardOn = false
  expect(service.reloadForInactiveActions()?.overrides).toEqual(saved)
})

it('preserves a saved macOS Paste reservation while adding a working Plan chord', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-plan-mode-'))
  try {
    const path = join(directory, 'keybindings.json')
    const action = 'chat.toggleCodexPlanMode'
    writeFileSync(path, JSON.stringify({ version: 1, keybindings: { [action]: ['Mod+V'] } }))
    expect(readKeybindingFile(path, 'darwin').overrides[action]).toEqual(['Mod+V'])
    expect(
      writeKeybindingOverride(path, 'darwin', action, ['Mod+V', 'Shift+Tab']).overrides[action]
    ).toEqual(['Mod+V', 'Shift+Tab'])
    expect(readKeybindingFile(path, 'darwin').overrides[action]).toEqual(['Mod+V', 'Shift+Tab'])
    const persisted = readFileSync(path, 'utf8')
    expect(() => writeKeybindingOverride(path, 'darwin', action, ['Cmd+V', 'Shift+Tab'])).toThrow(
      /reserved for Paste/
    )
    expect(() => writeKeybindingOverride(path, 'darwin', action, ['Mod+V', 'Mod+D'])).toThrow(
      /conflicts with .*Split pane right/i
    )
    expect(() => writeKeybindingOverride(path, 'darwin', action, ['DoubleTap+Alt'])).toThrow(
      /Double-tap modifier shortcuts are not supported/
    )
    expect(readKeybindingFile(path, 'darwin').overrides[action]).toEqual(['Mod+V', 'Shift+Tab'])
    expect(readFileSync(path, 'utf8')).toBe(persisted)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
