import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { resolveWindowShortcutAction } from '#shared/keybindings/window-shortcut-policy'
import { readKeybindingFile, writeKeybindingOverride } from './keybinding-file'
import { KeybindingService } from './keybinding-service'

it('preserves raw legacy shortcuts valid on another platform when saving a Linux override', () => {
  const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
  onTestFinished(() => rmSync(homePath, { recursive: true, force: true }))
  const path = join(homePath, 'keybindings.json')
  const action = 'sidebar.sleepingWorkspaces.toggle'
  writeFileSync(
    path,
    JSON.stringify({
      [action]: ['mod+x', 'Ctrl+X H'],
      platforms: { linux: { [action]: [] } }
    })
  )

  const linux = writeKeybindingOverride(path, 'linux', 'tab.newTerminal', ['Mod+Alt+A'])
  expect(linux.commonOverrides[action]).toBeUndefined()
  expect(linux.overrides[action]).toEqual([])
  expect(JSON.parse(readFileSync(path, 'utf8')).keybindings[action]).toEqual(['mod+x', 'Ctrl+X H'])
  expect(readKeybindingFile(path, 'darwin').commonOverrides[action]).toEqual(['Mod+X', 'Ctrl+X H'])
})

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

it('returns ⌘K to search while Agent Dashboard is off and restores its saved binding on re-enable', () => {
  const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
  onTestFinished(() => rmSync(homePath, { recursive: true, force: true }))
  let dashboardOn = true
  const service = new KeybindingService({
    homePath,
    platform: 'darwin',
    getUnavailableActionIds: () => (dashboardOn ? [] : ['dashboard.toggle'])
  })
  service.setActionBindings('dashboard.toggle', ['Mod+K'])
  const written = readFileSync(service.getPath(), 'utf8')
  const pressCommandK = () =>
    resolveWindowShortcutAction(
      { key: 'k', code: 'KeyK', meta: true },
      'darwin',
      service.getOverrides()
    )

  expect(pressCommandK()).toEqual({ type: 'toggleAgentDashboard' })

  dashboardOn = false
  service.reloadForInactiveActions()
  expect(pressCommandK()).toEqual({ type: 'toggleWorktreePalette' })
  expect(service.getSnapshot().overrides['dashboard.toggle']).toEqual(['Mod+K'])
  expect(readFileSync(service.getPath(), 'utf8')).toBe(written)

  dashboardOn = true
  service.reloadForInactiveActions()
  expect(pressCommandK()).toEqual({ type: 'toggleAgentDashboard' })

  dashboardOn = false
  service.reloadForInactiveActions()
  expect(
    service.setActionBindings('worktree.palette', ['Mod+K', 'Mod+Alt+Shift+Y']).overrides
  ).toMatchObject({ 'worktree.palette': ['Mod+K', 'Mod+Alt+Shift+Y'] })
})
