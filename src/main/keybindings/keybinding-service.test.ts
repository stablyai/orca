import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getUnavailableKeybindingActionIds } from '../../shared/keybindings/keybinding-feature-gates'
import { resolveWindowShortcutAction } from '../../shared/keybindings/window-shortcut-policy'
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

describe('KeybindingService file reloads', () => {
  it('keeps the last good bindings, under whichever floating predicate is current, while the file is unreadable', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    let floatingActive = true
    const service = new KeybindingService({
      homePath,
      platform: 'darwin',
      getFloatingWorkspaceShortcutsActive: () => floatingActive
    })
    service.setActionBindings('sidebar.left.toggle', ['Mod+Alt+J'])
    service.setActionBindings('floatingWorkspace.maximize', ['Mod+Alt+Shift+M'])
    // Floating workspaces off while the file is good, a save caught mid-edit, then on and off again.
    floatingActive = false
    service.reload()
    writeFileSync(service.getPath(), '{ "keybindings": {')
    floatingActive = true
    const active = service.reload()
    floatingActive = false
    const inactive = service.reload()

    expect(active.overrides).toEqual({
      'sidebar.left.toggle': ['Mod+Alt+J'],
      'floatingWorkspace.maximize': ['Mod+Alt+Shift+M']
    })
    expect(active.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['readFailed'])
    expect(inactive.overrides).toEqual({ 'sidebar.left.toggle': ['Mod+Alt+J'] })
    expect(inactive.floatingWorkspaceShortcutsActive).toBe(false)
  })

  it('keeps the last good bindings when a section has the wrong shape, but drops only a bad entry', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    const service = new KeybindingService({ homePath, platform: 'darwin' })
    service.setActionBindings('sidebar.left.toggle', ['Mod+Alt+J'])

    writeFileSync(service.getPath(), JSON.stringify({ keybindings: [] }))
    const wrongShape = service.reload()
    writeFileSync(
      service.getPath(),
      JSON.stringify({
        keybindings: { 'sidebar.left.toggle': ['Mod+Shift+U'], 'no.such.action': ['Mod+Alt+Q'] }
      })
    )
    const badEntry = service.reload()

    expect(wrongShape.overrides).toEqual({ 'sidebar.left.toggle': ['Mod+Alt+J'] })
    expect(wrongShape.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'sectionNotObject'
    ])
    expect(badEntry.overrides).toEqual({ 'sidebar.left.toggle': ['Mod+Shift+U'] })
    expect(badEntry.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['unknownAction'])
  })

  it('publishes a re-read only when the file differs from what is published', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    const service = new KeybindingService({ homePath, platform: 'darwin' })
    service.setActionBindings('sidebar.left.toggle', ['Mod+Alt+J'])

    expect(service.reloadIfChanged()).toBeNull()

    writeFileSync(
      service.getPath(),
      JSON.stringify({ keybindings: { 'sidebar.left.toggle': ['Mod+Shift+U'] } })
    )
    expect(service.reloadIfChanged()?.overrides['sidebar.left.toggle']).toEqual(['Mod+Shift+U'])
  })
})
