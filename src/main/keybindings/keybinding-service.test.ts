import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getUnavailableKeybindingActionIds } from './keybinding-feature-gates'
import { resolveWindowShortcutAction } from '../../shared/keybindings/window-shortcut-policy'
import type { KeybindingActionId } from '../../shared/keybindings/types'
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
  let hidden: readonly KeybindingActionId[] = []
  const newService = (): KeybindingService => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    return new KeybindingService({
      homePath,
      platform: 'darwin',
      getHiddenActionIds: () => hidden
    })
  }

  it.each([
    ['a disabled agent tab', 'tab.newAgent.claude', 'Mod+Shift+Y'],
    ['a board the profile does not have', 'workspace.openBoard', 'Mod+Alt+U']
  ] as const)('records a chord that only %s holds', (_row, hiddenAction, chord) => {
    const service = newService()
    hidden = [hiddenAction]
    service.setActionBindings(hiddenAction, [chord])

    const saved = service.setActionBindings('tab.newTerminal', [chord])

    expect(saved.overrides[hiddenAction]).toEqual([chord])
    expect(saved.overrides['tab.newTerminal']).toEqual([chord])
    expect(saved.diagnostics).toEqual([])
  })

  it('still blocks a chord held by a row that is visible', () => {
    const service = newService()
    hidden = ['tab.newAgent.codex']
    service.setActionBindings('tab.newAgent.claude', ['Mod+Shift+Y'])

    expect(() => service.setActionBindings('tab.newTerminal', ['Mod+Shift+Y'])).toThrow(
      /conflicts with another shortcut/
    )
    expect(service.getSnapshot().overrides['tab.newTerminal']).toBeUndefined()
  })

  it('reports the shared chord when the agent comes back and keeps the file as written', () => {
    const service = newService()
    hidden = ['tab.newAgent.claude']
    service.setActionBindings('tab.newAgent.claude', ['Mod+Shift+Y'])
    service.setActionBindings('tab.newTerminal', ['Mod+Shift+Y'])
    const written = readFileSync(service.getPath(), 'utf8')

    hidden = []
    const reloaded = service.reload()

    expect(reloaded.diagnostics).toHaveLength(1)
    expect(reloaded.diagnostics[0].severity).toBe('error')
    expect(reloaded.diagnostics[0].actionIds?.toSorted()).toEqual([
      'tab.newAgent.claude',
      'tab.newTerminal'
    ])
    expect(readFileSync(service.getPath(), 'utf8')).toBe(written)
    // Recording a free chord after the clash works and clears it.
    const fixed = service.setActionBindings('tab.newTerminal', ['Mod+Alt+Shift+Y'])
    expect(fixed.diagnostics).toEqual([])
    expect(fixed.overrides['tab.newAgent.claude']).toEqual(['Mod+Shift+Y'])
  })
})
