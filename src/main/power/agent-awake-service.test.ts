import { describe, expect, it, vi } from 'vitest'
import type { ComputerAwakeStatus } from '#shared/app-lifecycle/computer-awake-mode'
import type { PowerSaveBlocker } from './electron-awake-blocker'
import { AgentAwakeService } from './agent-awake-service'

vi.mock('electron', () => ({
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  powerSaveBlocker: {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => false)
  }
}))

function createTestAwakeHarness() {
  let held = false
  const macosAssertion = {
    start: vi.fn(() => {
      held = true
      return true
    }),
    stop: vi.fn(() => {
      held = false
    }),
    dispose: vi.fn(() => {
      held = false
    })
  }
  const noopAssertion = {
    start: vi.fn(() => false),
    stop: vi.fn(),
    dispose: vi.fn()
  }
  const blocker: PowerSaveBlocker = {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => false)
  }
  const service = new AgentAwakeService({
    platform: 'darwin',
    powerMonitor: null,
    now: () => 1_000_000,
    blocker,
    macosAssertion,
    linuxAssertion: noopAssertion,
    windowsAssertion: noopAssertion,
    logger: { debug: vi.fn(), warn: vi.fn() }
  })
  return {
    service,
    macosAssertion,
    isHeld: () => held
  }
}

describe('AgentAwakeService terminal process keep-awake composition', () => {
  it('stays disengaged by default when terminal processes run unless explicitly enabled', () => {
    const { service, isHeld } = createTestAwakeHarness()
    try {
      expect(service.isTerminalProcessAwakeEnabled()).toBe(false)
      service.setActiveTerminalProcessCount(2)
      expect(isHeld()).toBe(false)
      expect(service.getStatus()).toEqual({ mode: 'off', active: false, reasons: [] })
    } finally {
      service.dispose()
    }
  })

  it('engages immediately when enabled with a running terminal process and releases when disabled or idle', () => {
    const { service, isHeld } = createTestAwakeHarness()
    try {
      const published: ComputerAwakeStatus[] = []
      service.subscribe((status) => published.push(status))

      // Terminal already running before the user turns the opt-in setting on.
      service.setActiveTerminalProcessCount(1)
      expect(isHeld()).toBe(false)

      service.setKeepAwakeWhileTerminalProcessesRun(true)
      expect(isHeld()).toBe(true)
      expect(service.getStatus()).toEqual({
        mode: 'off',
        active: true,
        reasons: ['terminal']
      })

      // Last terminal process finishes -> immediate release.
      service.setActiveTerminalProcessCount(0)
      expect(isHeld()).toBe(false)
      expect(service.getStatus()).toEqual({ mode: 'off', active: false, reasons: [] })

      // Another process starts, then the setting toggles off -> immediate release.
      service.setActiveTerminalProcessCount(1)
      expect(isHeld()).toBe(true)
      service.setKeepAwakeWhileTerminalProcessesRun(false)
      expect(isHeld()).toBe(false)
      expect(service.getStatus()).toEqual({ mode: 'off', active: false, reasons: [] })
      expect(published).toEqual([
        { mode: 'off', active: false, reasons: [] },
        { mode: 'off', active: true, reasons: ['terminal'] },
        { mode: 'off', active: false, reasons: [] },
        { mode: 'off', active: true, reasons: ['terminal'] },
        { mode: 'off', active: false, reasons: [] }
      ])
    } finally {
      service.dispose()
    }
  })

  it('composes cleanly with agent and manual holds and publishes reason transitions', () => {
    const { service, isHeld } = createTestAwakeHarness()
    try {
      const published: ComputerAwakeStatus[] = []
      service.subscribe((status) => published.push(status))

      service.applySettings({ mode: 'auto', keepAwakeWhileTerminalProcessesRun: true })
      service.setActiveTerminalProcessCount(1)
      expect(isHeld()).toBe(true)
      expect(service.getStatus()).toEqual({
        mode: 'auto',
        active: true,
        reasons: ['terminal']
      })

      // An agent starts working while the terminal process is still running.
      service.observeStatusFreshness({
        paneKey: 'tab-1:leaf-1',
        state: 'working',
        receivedAt: 1_000_000,
        observedInCurrentRuntime: true,
        worktreeId: 'wt-1'
      })
      expect(service.getStatus()).toEqual({
        mode: 'auto',
        active: true,
        reasons: ['agent', 'terminal']
      })

      // Turning off terminal keep-awake leaves the running agent hold intact.
      service.setKeepAwakeWhileTerminalProcessesRun(false)
      expect(isHeld()).toBe(true)
      expect(service.getStatus()).toEqual({
        mode: 'auto',
        active: true,
        reasons: ['agent']
      })

      // Re-enable terminal hold and clear the agent; terminal hold keeps awake alone.
      service.setKeepAwakeWhileTerminalProcessesRun(true)
      service.updateStatus('tab-1:leaf-1', undefined)
      expect(isHeld()).toBe(true)
      expect(service.getStatus()).toEqual({
        mode: 'auto',
        active: true,
        reasons: ['terminal']
      })

      // Manual On mode stays held even when terminal setting turns off and terminals clear.
      service.setMode('on')
      expect(service.getStatus()).toEqual({
        mode: 'on',
        active: true,
        reasons: ['manual']
      })
      service.setKeepAwakeWhileTerminalProcessesRun(false)
      service.setActiveTerminalProcessCount(0)
      expect(isHeld()).toBe(true)
      expect(service.getStatus()).toEqual({
        mode: 'on',
        active: true,
        reasons: ['manual']
      })

      expect(published.map((entry) => entry.reasons)).toEqual([
        [],
        ['terminal'],
        ['agent', 'terminal'],
        ['agent'],
        ['agent', 'terminal'],
        ['terminal'],
        ['manual']
      ])
    } finally {
      service.dispose()
    }
  })

  it('respects team policy blocks and never pollutes maintenance agent counts', () => {
    const { service, isHeld } = createTestAwakeHarness()
    try {
      const policyEvents: boolean[] = []
      service.subscribeTerminalProcessAwakeEnabled((enabled) => policyEvents.push(enabled))

      service.setKeepAwakeWhileTerminalProcessesRun(true)
      service.setActiveTerminalProcessCount(3)
      expect(isHeld()).toBe(true)
      expect(service.getWorkingAgentCount()).toBe(0)
      expect(service.getMaintenanceActiveWorktreeIds()).toEqual([])

      service.setBlockedByTeam(true)
      expect(service.isTerminalProcessAwakeEnabled()).toBe(false)
      expect(isHeld()).toBe(false)
      expect(service.getStatus()).toEqual({ mode: 'off', active: false, reasons: [] })

      service.setBlockedByTeam(false)
      expect(service.isTerminalProcessAwakeEnabled()).toBe(true)
      expect(isHeld()).toBe(true)
      expect(service.getStatus()).toEqual({
        mode: 'off',
        active: true,
        reasons: ['terminal']
      })
      expect(policyEvents).toEqual([true, false, true])
    } finally {
      service.dispose()
    }
  })
})
