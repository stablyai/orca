// Perf contract for #58840 (STA-20371): key events reuse one masked dispatch map while the saved
// overrides and the feature gates are unchanged, and a rebind or gate flip replaces it.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as FeatureGatesModule from '../../shared/keybindings/keybinding-feature-gates'
import { getUnavailableKeybindingActionIds } from '../../shared/keybindings/keybinding-feature-gates'
import { KeybindingService } from './keybinding-service'

const counts = vi.hoisted(() => ({ masks: 0 }))

vi.mock('../../shared/keybindings/keybinding-feature-gates', async (importOriginal) => {
  const actual = await importOriginal<typeof FeatureGatesModule>()
  return {
    ...actual,
    maskUnavailableKeybindingOverrides: (
      ...args: Parameters<typeof actual.maskUnavailableKeybindingOverrides>
    ) => {
      counts.masks += 1
      return actual.maskUnavailableKeybindingOverrides(...args)
    }
  }
})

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

    counts.masks = 0
    const first = service.getOverrides()
    expect(first['dashboard.toggle']).toEqual([])
    for (let i = 0; i < 20; i++) {
      expect(service.getOverrides()).toBe(first)
    }
    expect(counts.masks).toBe(1)

    dashboardEnabled = true
    expect(service.getOverrides()['dashboard.toggle']).toEqual(['Mod+Alt+Shift+J'])
    service.getOverrides()
    expect(counts.masks).toBe(2)

    // A rebind while the gate is on takes effect at once, not from a stale cached map.
    service.setActionBindings('dashboard.toggle', ['Mod+Alt+Shift+K'])
    expect(service.getOverrides()['dashboard.toggle']).toEqual(['Mod+Alt+Shift+K'])
    service.getOverrides()
    expect(counts.masks).toBe(3)
  })
})
