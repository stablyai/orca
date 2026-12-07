// Perf contract for #58840 (STA-20371): key events reuse one masked dispatch map while the saved
// overrides and the feature gates are unchanged, and a rebind or gate flip replaces it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { getUnavailableKeybindingActionIds } from '../../shared/keybindings/keybinding-feature-gates'
import { KeybindingService } from './keybinding-service'

const homes: string[] = []

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

describe('KeybindingService dispatch map', () => {
  it('reuses one dispatch map across key events and rebuilds it when its inputs change', () => {
    const homePath = mkdtempSync(join(tmpdir(), 'orca-keybindings-'))
    homes.push(homePath)
    let dashboardEnabled = false
    const service = new KeybindingService({
      homePath,
      platform: 'darwin',
      getUnavailableActionIds: () =>
        getUnavailableKeybindingActionIds({ experimentalAgentDashboardPopout: dashboardEnabled })
    })
    service.setActionBindings('dashboard.toggle', ['Mod+Alt+Shift+J'])

    const first = service.getOverrides()
    expect(first['dashboard.toggle']).toEqual([])
    expect(service.getOverrides()).toBe(first)

    dashboardEnabled = true
    expect(service.getOverrides()['dashboard.toggle']).toEqual(['Mod+Alt+Shift+J'])

    // A rebind while the gate is on takes effect at once, not from a stale cached map.
    service.setActionBindings('dashboard.toggle', ['Mod+Alt+Shift+K'])
    expect(service.getOverrides()['dashboard.toggle']).toEqual(['Mod+Alt+Shift+K'])
  })
})
