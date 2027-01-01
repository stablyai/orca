import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clientOnlyUnverifiableInspection,
  type TerminalProcessInspection
} from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import {
  hasActiveTerminalProcess,
  TerminalProcessAwakeMonitor
} from './terminal-process-awake-monitor'

describe('hasActiveTerminalProcess', () => {
  it('returns false for idle interactive shells across platforms and for unverifiable inspections', () => {
    const idleCases: TerminalProcessInspection[] = [
      {
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children',
        idleShellProven: true
      },
      { foregroundProcess: 'bash', hasChildProcesses: false, childProcessEvidence: 'no-children' },
      { foregroundProcess: 'fish', hasChildProcesses: false },
      { foregroundProcess: 'sh', hasChildProcesses: false, childProcessEvidence: 'no-children' },
      {
        foregroundProcess: 'pwsh.exe',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      },
      {
        foregroundProcess: 'powershell.exe',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      },
      {
        foregroundProcess: 'cmd.exe',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      },
      { foregroundProcess: null, hasChildProcesses: false, childProcessEvidence: 'no-children' },
      { foregroundProcess: 'zsh', hasChildProcesses: true, childProcessEvidence: 'unverifiable' },
      clientOnlyUnverifiableInspection('terminal_gone'),
      clientOnlyUnverifiableInspection('timeout')
    ]

    for (const inspection of idleCases) {
      expect(hasActiveTerminalProcess(inspection)).toBe(false)
    }
  })

  it('returns true for active foreground commands and background child processes under shells', () => {
    const activeCases: TerminalProcessInspection[] = [
      { foregroundProcess: 'npm', hasChildProcesses: true, childProcessEvidence: 'children' },
      { foregroundProcess: 'cargo', hasChildProcesses: true, childProcessEvidence: 'children' },
      { foregroundProcess: 'python3', hasChildProcesses: true, childProcessEvidence: 'children' },
      { foregroundProcess: 'node', hasChildProcesses: true, childProcessEvidence: 'children' },
      // `exec sleep 60` replaces the shell so there are no child processes beneath it.
      { foregroundProcess: 'sleep', hasChildProcesses: false, childProcessEvidence: 'no-children' },
      // Background job (`sleep 600 &`) returns prompt to zsh while keeping a child alive.
      { foregroundProcess: 'zsh', hasChildProcesses: true, childProcessEvidence: 'children' },
      { foregroundProcess: 'pwsh.exe', hasChildProcesses: true, childProcessEvidence: 'children' },
      // Legacy provider without childProcessEvidence still reports hasChildProcesses.
      { foregroundProcess: 'bash', hasChildProcesses: true }
    ]

    for (const inspection of activeCases) {
      expect(hasActiveTerminalProcess(inspection)).toBe(true)
    }
  })

  it('does not treat idle interactive agent CLIs or Windows WSL wrappers as generic running terminal processes', () => {
    expect(
      hasActiveTerminalProcess({
        foregroundProcess: 'claude',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
    ).toBe(false)
    expect(
      hasActiveTerminalProcess({
        foregroundProcess: 'codex',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
    ).toBe(false)
    expect(
      hasActiveTerminalProcess({
        foregroundProcess: 'wsl.exe',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
    ).toBe(false)
    expect(
      hasActiveTerminalProcess({
        foregroundProcess: 'wsl',
        hasChildProcesses: true,
        childProcessEvidence: 'unverifiable'
      })
    ).toBe(false)
    expect(
      hasActiveTerminalProcess({
        foregroundProcess: 'wslhost.exe',
        hasChildProcesses: true
      })
    ).toBe(false)
  })
})

describe('TerminalProcessAwakeMonitor', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does zero inspections and schedules zero timers when disabled or when zero local terminals exist', async () => {
    let localPtys = ['pty-1']
    const inspectPty = vi.fn(async (): Promise<TerminalProcessInspection> => ({
      foregroundProcess: 'npm',
      hasChildProcesses: true,
      childProcessEvidence: 'children'
    }))
    const reported: number[] = []
    const monitor = new TerminalProcessAwakeMonitor({
      listLocalPtyIds: () => localPtys,
      inspectPty,
      onActiveCountChanged: (count) => reported.push(count)
    })

    try {
      monitor.noteTerminalsChanged()
      monitor.noteTerminalActivity('pty-1')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(inspectPty).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      expect(reported).toEqual([])

      // Enable with zero local terminals open -> still zero timers and zero inspections.
      localPtys = []
      monitor.setEnabled(true)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(inspectPty).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      monitor.dispose()
    }
  })

  it('engages on active terminal processes, ignores idle shells, and releases immediately on finish or exit', async () => {
    const localPtys = new Set(['pty-1'])
    const inspections = new Map<string, TerminalProcessInspection>([
      [
        'pty-1',
        {
          foregroundProcess: 'zsh',
          hasChildProcesses: false,
          childProcessEvidence: 'no-children',
          idleShellProven: true
        }
      ]
    ])
    const reported: number[] = []
    const monitor = new TerminalProcessAwakeMonitor({
      listLocalPtyIds: () => [...localPtys],
      inspectPty: async (ptyId) =>
        inspections.get(ptyId) ?? clientOnlyUnverifiableInspection('terminal_gone'),
      onActiveCountChanged: (count) => reported.push(count),
      activePollMs: 10_000,
      idleBackoffMs: [5_000, 10_000],
      eventDebounceMs: 100
    })

    try {
      monitor.setEnabled(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(reported).toEqual([])

      // Process starts in pty-1.
      inspections.set('pty-1', {
        foregroundProcess: 'cargo',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
      monitor.noteTerminalActivity('pty-1')
      await vi.advanceTimersByTimeAsync(100)
      expect(reported).toEqual([1])

      // Process finishes -> command activity triggers immediate re-inspection and release.
      inspections.set('pty-1', {
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      })
      monitor.noteTerminalActivity('pty-1')
      await vi.advanceTimersByTimeAsync(100)
      expect(reported).toEqual([1, 0])

      // Start another process, then close the terminal -> synchronous release & zero timers left.
      inspections.set('pty-1', {
        foregroundProcess: 'sleep',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
      monitor.noteTerminalActivity('pty-1')
      await vi.advanceTimersByTimeAsync(100)
      expect(reported).toEqual([1, 0, 1])

      localPtys.delete('pty-1')
      monitor.noteTerminalExited('pty-1')
      expect(reported).toEqual([1, 0, 1, 0])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      monitor.dispose()
    }
  })

  it('prevents an in-flight inspection from resurrecting keep-awake after terminal exit, disable, or dispose', async () => {
    const localPtys = new Set(['pty-1'])
    let resolveInspection: ((value: TerminalProcessInspection) => void) | null = null
    let abortedSignals = 0
    const reported: number[] = []

    const monitor = new TerminalProcessAwakeMonitor({
      listLocalPtyIds: () => [...localPtys],
      inspectPty: (_ptyId, signal) =>
        new Promise<TerminalProcessInspection>((resolve) => {
          signal.addEventListener('abort', () => {
            abortedSignals += 1
          })
          resolveInspection = resolve
        }),
      onActiveCountChanged: (count) => reported.push(count)
    })

    try {
      // Case 1: terminal exits while inspectPty is in flight.
      monitor.setEnabled(true)
      expect(resolveInspection).not.toBeNull()
      localPtys.delete('pty-1')
      monitor.noteTerminalExited('pty-1')
      resolveInspection!({
        foregroundProcess: 'npm',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(reported).toEqual([])
      expect(vi.getTimerCount()).toBe(0)

      // Case 2: setting toggles off while inspectPty is in flight.
      localPtys.add('pty-2')
      resolveInspection = null
      monitor.noteTerminalsChanged()
      await vi.advanceTimersByTimeAsync(150)
      expect(resolveInspection).not.toBeNull()
      monitor.setEnabled(false)
      expect(abortedSignals).toBeGreaterThanOrEqual(1)
      resolveInspection!({
        foregroundProcess: 'npm',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(reported).toEqual([])
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      monitor.dispose()
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores stale results and runs a replacement scan when toggled off/on or terminals churn while a scan is in flight', async () => {
    const localPtys = new Set(['pty-1'])
    const pending: {
      ptyId: string
      resolve: (value: TerminalProcessInspection) => void
    }[] = []
    const reported: number[] = []
    let nextResult: TerminalProcessInspection = {
      foregroundProcess: 'cargo',
      hasChildProcesses: true,
      childProcessEvidence: 'children'
    }

    const monitor = new TerminalProcessAwakeMonitor({
      listLocalPtyIds: () => [...localPtys],
      inspectPty: (ptyId) => {
        if (pending.length === 0) {
          return new Promise<TerminalProcessInspection>((resolve) => {
            pending.push({ ptyId, resolve })
          })
        }
        return Promise.resolve(nextResult)
      },
      onActiveCountChanged: (count) => reported.push(count),
      activePollMs: 10_000,
      idleBackoffMs: [5_000],
      eventDebounceMs: 100
    })

    try {
      // Case 1: disable and immediately re-enable while the first scan is still pending.
      monitor.setEnabled(true)
      expect(pending).toHaveLength(1)
      monitor.setEnabled(false)
      monitor.setEnabled(true)

      // Old scan settles with an idle shell; stale results must be dropped and the replacement scan must run.
      pending[0].resolve({
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      })
      await vi.advanceTimersByTimeAsync(100)
      expect(reported).toEqual([1])
      expect(vi.getTimerCount()).toBeGreaterThan(0)

      // Case 2: last terminal closes and a new terminal opens while an inspection is still pending.
      pending.length = 0
      nextResult = {
        foregroundProcess: 'npm',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      }
      monitor.noteTerminalActivity('pty-1')
      await vi.advanceTimersByTimeAsync(100)
      expect(pending).toHaveLength(1)
      expect(pending[0].ptyId).toBe('pty-1')

      localPtys.delete('pty-1')
      monitor.noteTerminalExited('pty-1')
      expect(reported).toEqual([1, 0])

      localPtys.add('pty-2')
      monitor.noteTerminalsChanged()

      // Prior scan for pty-1 settles; stale results are ignored and replacement scan inspects pty-2.
      pending[0].resolve({
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      })
      await vi.advanceTimersByTimeAsync(100)
      expect(reported).toEqual([1, 0, 1])
      expect(vi.getTimerCount()).toBeGreaterThan(0)
    } finally {
      monitor.dispose()
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retains known-active holds across a single transient failure or unverifiable read while releasing on repeated failures, confirmed idle, exit, or disable', async () => {
    const localPtys = new Set(['pty-1'])
    let nextStep: () => Promise<TerminalProcessInspection> = async () =>
      clientOnlyUnverifiableInspection('timeout')
    const reported: number[] = []

    const monitor = new TerminalProcessAwakeMonitor({
      listLocalPtyIds: () => [...localPtys],
      inspectPty: () => nextStep(),
      onActiveCountChanged: (count) => reported.push(count),
      activePollMs: 1_000,
      idleBackoffMs: [500],
      eventDebounceMs: 50
    })

    try {
      // Inactive PTY with unverifiable or throwing inspection must never start a hold.
      monitor.setEnabled(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(reported).toEqual([])

      nextStep = async () => {
        throw new Error('transient ps failure')
      }
      await vi.advanceTimersByTimeAsync(500)
      expect(reported).toEqual([])

      // Active PTY engages keep-awake.
      const activeInspection: TerminalProcessInspection = {
        foregroundProcess: 'cargo',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      }
      nextStep = async () => activeInspection
      await vi.advanceTimersByTimeAsync(500)
      expect(reported).toEqual([1])

      // Single transient throw retains active hold -> next active scan keeps count at [1] without flapping.
      nextStep = async () => {
        throw new Error('transient ps timeout')
      }
      await vi.advanceTimersByTimeAsync(1_000)
      expect(reported).toEqual([1])

      nextStep = async () => activeInspection
      await vi.advanceTimersByTimeAsync(1_000)
      expect(reported).toEqual([1])

      // Single transient unverifiable child verdict retains hold, then recovers cleanly.
      nextStep = async () => ({
        foregroundProcess: 'zsh',
        hasChildProcesses: true,
        childProcessEvidence: 'unverifiable'
      })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(reported).toEqual([1])

      nextStep = async () => activeInspection
      await vi.advanceTimersByTimeAsync(1_000)
      expect(reported).toEqual([1])

      // Single client-only unverifiable inspection retains hold, then a second consecutive failure exceeds grace and releases.
      nextStep = async () => clientOnlyUnverifiableInspection('timeout')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(reported).toEqual([1])

      nextStep = async () => {
        throw new Error('persistent failure')
      }
      await vi.advanceTimersByTimeAsync(1_000)
      expect(reported).toEqual([1, 0])

      // Confirmed idle states (idleShellProven, WSL host, interactive agent CLI) release immediately with zero grace delay.
      for (const confirmedIdle of [
        {
          foregroundProcess: 'zsh',
          hasChildProcesses: false,
          childProcessEvidence: 'no-children',
          idleShellProven: true
        } satisfies TerminalProcessInspection,
        {
          foregroundProcess: 'wsl.exe',
          hasChildProcesses: true,
          childProcessEvidence: 'unverifiable'
        } satisfies TerminalProcessInspection,
        {
          foregroundProcess: 'claude',
          hasChildProcesses: true,
          childProcessEvidence: 'children'
        } satisfies TerminalProcessInspection
      ]) {
        nextStep = async () => activeInspection
        monitor.noteTerminalActivity('pty-1')
        await vi.advanceTimersByTimeAsync(50)
        expect(reported.at(-1)).toBe(1)

        nextStep = async () => confirmedIdle
        await vi.advanceTimersByTimeAsync(1_000)
        expect(reported.at(-1)).toBe(0)
      }

      // Disable and exit release immediately even while in grace.
      nextStep = async () => activeInspection
      monitor.noteTerminalActivity('pty-1')
      await vi.advanceTimersByTimeAsync(50)
      expect(reported.at(-1)).toBe(1)
      nextStep = async () => {
        throw new Error('transient')
      }
      await vi.advanceTimersByTimeAsync(1_000)
      expect(reported.at(-1)).toBe(1)
      monitor.setEnabled(false)
      expect(reported.at(-1)).toBe(0)
    } finally {
      monitor.dispose()
    }
    expect(vi.getTimerCount()).toBe(0)
  })
})
