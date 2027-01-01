import { describe, expect, it, vi } from 'vitest'
import type { ComputerAwakeStatus } from '#shared/app-lifecycle/computer-awake-mode'
import type { PowerSaveBlocker } from './electron-awake-blocker'
import type { AgentAwakeStatus } from './agent-awake-status-lease'
import { AgentAwakeService } from './agent-awake-service'

vi.mock('electron', () => ({
  powerMonitor: { on: vi.fn(), off: vi.fn() },
  powerSaveBlocker: {
    start: vi.fn(() => 1),
    stop: vi.fn(),
    isStarted: vi.fn(() => false)
  }
}))

function createTestAwakeHarness(options?: {
  nativeAssertionResult?: boolean
  blockerStart?: PowerSaveBlocker['start']
}) {
  let held = false
  const nativeAssertionResult = options?.nativeAssertionResult ?? true
  const macosAssertion = {
    start: vi.fn(() => {
      held = nativeAssertionResult
      return nativeAssertionResult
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
  const blockerStart = vi.fn(options?.blockerStart ?? (() => 1))
  const blocker: PowerSaveBlocker = {
    start: blockerStart,
    stop: vi.fn(),
    isStarted: vi.fn(() => false)
  }
  const logger = { debug: vi.fn(), warn: vi.fn() }
  const service = new AgentAwakeService({
    platform: 'darwin',
    powerMonitor: null,
    now: () => 1_000_000,
    blocker,
    macosAssertion,
    linuxAssertion: noopAssertion,
    windowsAssertion: noopAssertion,
    logger
  })
  return {
    service,
    macosAssertion,
    blockerStart,
    logger,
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

  it('suppresses repeated blocker retries after acquisition failure while still publishing agent reason over an active terminal hold', () => {
    const failed = createTestAwakeHarness({
      nativeAssertionResult: false,
      blockerStart: () => {
        throw new Error('powerSaveBlocker unavailable')
      }
    })
    try {
      failed.service.setMode('auto')
      const working: AgentAwakeStatus = {
        paneKey: 'tab-1:leaf-1',
        state: 'working',
        receivedAt: 1_000_000,
        observedInCurrentRuntime: true,
        worktreeId: 'wt-1'
      }
      failed.service.observeStatusFreshness(working)
      expect(failed.service.getStatus()).toEqual({ mode: 'auto', active: false, reasons: [] })
      expect(failed.blockerStart).toHaveBeenCalledTimes(1)
      expect(failed.logger.warn).toHaveBeenCalledTimes(1)

      // Subsequent freshness heartbeats must not retry the failing blocker or spam warnings.
      failed.service.observeStatusFreshness({ ...working, receivedAt: 1_001_000 })
      failed.service.observeStatusFreshness({ ...working, receivedAt: 1_002_000 })
      expect(failed.blockerStart).toHaveBeenCalledTimes(1)
      expect(failed.logger.warn).toHaveBeenCalledTimes(1)
    } finally {
      failed.service.dispose()
    }

    const activeTerminal = createTestAwakeHarness()
    try {
      activeTerminal.service.applySettings({
        mode: 'auto',
        keepAwakeWhileTerminalProcessesRun: true
      })
      activeTerminal.service.setActiveTerminalProcessCount(1)
      expect(activeTerminal.service.getStatus()).toEqual({
        mode: 'auto',
        active: true,
        reasons: ['terminal']
      })
      const startCallsBeforeFreshness = activeTerminal.macosAssertion.start.mock.calls.length

      activeTerminal.service.observeStatusFreshness({
        paneKey: 'tab-1:leaf-1',
        state: 'working',
        receivedAt: 1_000_000,
        observedInCurrentRuntime: true,
        worktreeId: 'wt-1'
      })
      expect(activeTerminal.service.getStatus()).toEqual({
        mode: 'auto',
        active: true,
        reasons: ['agent', 'terminal']
      })
      expect(activeTerminal.macosAssertion.start).toHaveBeenCalledTimes(startCallsBeforeFreshness)
    } finally {
      activeTerminal.service.dispose()
    }
  })
})
