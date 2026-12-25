import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getUnavailableKeybindingActionIds } from '../../shared/keybindings/keybinding-feature-gates'
import { resolveWindowShortcutAction } from '../../shared/keybindings/window-shortcut-policy'
import { hiddenKeybindingActionIds } from '../../shared/keybindings/hidden-actions'
import { KeybindingService } from './keybinding-service'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

describe('KeybindingService dispatch overrides', () => {
  it('keeps a switched-off dashboard chord stored but stops it claiming the key', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    let dashboardEnabled = true
    const service = new KeybindingService({
      homePath,
      platform: 'darwin',
      getUnavailableActionIds: () =>
        getUnavailableKeybindingActionIds({ experimentalAgentDashboardPopout: dashboardEnabled })
    })
    service.setActionBindings('dashboard.toggle', ['Mod+Alt+Shift+J'])
    const chord = { type: 'keyDown', key: 'j', code: 'KeyJ', meta: true, alt: true, shift: true }

    expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toEqual({
      type: 'toggleAgentDashboard'
    })

    dashboardEnabled = false
    expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toBeNull()
    expect(service.getSnapshot().overrides['dashboard.toggle']).toEqual(['Mod+Alt+Shift+J'])

    dashboardEnabled = true
    expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toEqual({
      type: 'toggleAgentDashboard'
    })
  })

  it('keeps a new profile’s saved board chord stored but lets the key fall through', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    let workspaceBoardAvailable: boolean | undefined = false
    const service = new KeybindingService({
      homePath,
      platform: 'darwin',
      getUnavailableActionIds: () =>
        getUnavailableKeybindingActionIds({
          experimentalAgentDashboardPopout: true,
          workspaceBoardAvailable
        })
    })
    // A chord synced or restored from a profile that had the board.
    service.setActionBindings('workspace.openBoard', ['Mod+Alt+Shift+B'])
    const chord = { type: 'keyDown', key: 'b', code: 'KeyB', meta: true, alt: true, shift: true }

    expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toBeNull()
    expect(service.getSnapshot().overrides['workspace.openBoard']).toEqual(['Mod+Alt+Shift+B'])

    // Existing profiles, and records without the stamp, keep the chord.
    for (const available of [true, undefined]) {
      workspaceBoardAvailable = available
      expect(resolveWindowShortcutAction(chord, 'darwin', service.getOverrides())).toEqual({
        type: 'openWorkspaceBoard'
      })
    }
  })

  it('masks the dashboard and the board independently', () => {
    expect(
      getUnavailableKeybindingActionIds({
        experimentalAgentDashboardPopout: false,
        workspaceBoardAvailable: false
      })
    ).toEqual(['dashboard.toggle', 'workspace.openBoard'])
    expect(
      getUnavailableKeybindingActionIds({
        experimentalAgentDashboardPopout: true,
        workspaceBoardAvailable: false
      })
    ).toEqual(['workspace.openBoard'])
    expect(getUnavailableKeybindingActionIds({ experimentalAgentDashboardPopout: true })).toEqual(
      []
    )
  })
})

describe('KeybindingService with hidden Settings rows', () => {
  type RowSettings = Parameters<typeof hiddenKeybindingActionIds>[0]
  let settings: RowSettings = null
  const newService = (rowSettings: RowSettings): KeybindingService => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    settings = rowSettings
    return new KeybindingService({
      homePath,
      platform: 'darwin',
      getHiddenActionIds: () => hiddenKeybindingActionIds(settings)
    })
  }

  it.each([
    ['a disabled agent', 'tab.newAgent.claude', { disabledTuiAgents: ['claude'] }],
    ['an unavailable board', 'workspace.openBoard', { workspaceBoardAvailable: false }]
  ] as const)('records a chord held only by %s', (_row, hiddenAction, rowSettings) => {
    const service = newService(rowSettings)
    service.setActionBindings(hiddenAction, ['Mod+Shift+Y'])

    const saved = service.setActionBindings('tab.newTerminal', ['Mod+Shift+Y'])

    expect(saved.overrides[hiddenAction]).toEqual(['Mod+Shift+Y'])
    expect(saved.overrides['tab.newTerminal']).toEqual(['Mod+Shift+Y'])
    expect(saved.diagnostics).toEqual([])
  })

  it('still blocks a chord held by a visible row', () => {
    const service = newService({ disabledTuiAgents: ['codex'] })
    service.setActionBindings('tab.newAgent.claude', ['Mod+Shift+Y'])

    expect(() => service.setActionBindings('tab.newTerminal', ['Mod+Shift+Y'])).toThrow(
      /conflicts with another shortcut/
    )
  })

  it('reports a shared chord and keeps the file when the agent comes back', () => {
    const service = newService({ disabledTuiAgents: ['claude'] })
    service.setActionBindings('tab.newAgent.claude', ['Mod+Shift+Y'])
    service.setActionBindings('tab.newTerminal', ['Mod+Shift+Y'])
    const written = readFileSync(service.getPath(), 'utf8')

    settings = { disabledTuiAgents: [] }

    expect(service.reload().diagnostics[0]?.actionIds?.toSorted()).toEqual([
      'tab.newAgent.claude',
      'tab.newTerminal'
    ])
    expect(readFileSync(service.getPath(), 'utf8')).toBe(written)
  })
})

it('keeps a saved chord that a built-in default claims later, and the default loses only that chord', () => {
  const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
  homes.push(homePath)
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
