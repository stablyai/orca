import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { TerminalIdentitySource } from '../identity/terminal-identity-source'
import { newPtyRecord } from './new-pty-record'
import {
  bindTerminalProcessAwakeToRuntime,
  type TerminalProcessAwakeRuntime
} from './terminal-process-awake-binding'

describe('bindTerminalProcessAwakeToRuntime', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('tracks only local live PTYs, excludes remote SSH PTYs, and reacts immediately to command activity and exit', async () => {
    const identity = new TerminalIdentitySource(() => {})
    const exited = new Set<string>()
    const commandActivityListeners = new Set<(ptyId: string) => void>()
    const inspections = new Map<string, TerminalProcessInspection>()
    const inspectedIds: string[] = []
    const inspectOptions: Parameters<LocalPtyProvider['inspectProcess']>[1][] = []

    const provider = new LocalPtyProvider()
    vi.spyOn(provider, 'hasPty').mockImplementation(
      (id: string) => identity.ptys.get(id)?.connected === true && !exited.has(id)
    )
    vi.spyOn(provider, 'inspectProcess').mockImplementation(async (id: string, options) => {
      inspectedIds.push(id)
      inspectOptions.push(options)
      return (
        inspections.get(id) ?? {
          foregroundProcess: 'zsh',
          hasChildProcesses: false,
          childProcessEvidence: 'no-children'
        }
      )
    })

    const runtime: TerminalProcessAwakeRuntime = {
      parts: {
        records: {
          ptysById: identity.ptys,
          watchPtyChanges: identity.watchPtyChanges
        },
        ptyHost: {
          isPtyKnownExited: (ptyId: string) => exited.has(ptyId)
        },
        host: {
          getLocalProvider: () => provider
        },
        output: {
          subscribeCommandActivity: (listener: (ptyId: string) => void) => {
            commandActivityListeners.add(listener)
            return () => commandActivityListeners.delete(listener)
          }
        }
      }
    }

    const counts: number[] = []
    const binding = bindTerminalProcessAwakeToRuntime(runtime, (count) => counts.push(count))

    try {
      // Seed one remote SSH terminal, one local WSL terminal, and one idle local terminal.
      identity.createPty(
        newPtyRecord(
          {
            ptyId: 'ssh-pty-1',
            worktreeId: 'wt-1',
            connectionId: 'ssh-host-a',
            wslDistro: null
          },
          { connected: true },
          null
        )
      )
      identity.createPty(
        newPtyRecord(
          {
            ptyId: 'wsl-pty-1',
            worktreeId: 'wt-1',
            connectionId: null,
            wslDistro: 'Ubuntu'
          },
          { connected: true },
          null
        )
      )
      const local = identity.createPty(
        newPtyRecord(
          {
            ptyId: 'local-pty-1',
            worktreeId: 'wt-1',
            connectionId: null,
            wslDistro: null
          },
          { connected: true },
          null
        )
      )
      inspections.set('ssh-pty-1', {
        foregroundProcess: 'cargo',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
      inspections.set('wsl-pty-1', {
        foregroundProcess: 'wsl.exe',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
      inspections.set('local-pty-1', {
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        childProcessEvidence: 'no-children'
      })

      binding.setEnabled(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(inspectedIds).toEqual(['local-pty-1'])
      expect(inspectOptions).toEqual([
        expect.objectContaining({
          steadyState: true,
          scanChildProcesses: true,
          ignoreIdleNestedShells: true
        })
      ])
      expect(counts).toEqual([])

      // Local command starts -> command activity wakes monitor and engages hold.
      inspections.set('local-pty-1', {
        foregroundProcess: 'npm',
        hasChildProcesses: true,
        childProcessEvidence: 'children'
      })
      for (const listener of commandActivityListeners) {
        listener('local-pty-1')
      }
      await vi.advanceTimersByTimeAsync(200)
      expect(counts).toEqual([1])

      // Local PTY disconnects/exits -> immediate release without waiting for poll.
      exited.add('local-pty-1')
      identity.setPtyConnected(local, false)
      expect(counts).toEqual([1, 0])
      expect(vi.getTimerCount()).toBe(0)
      expect(inspectedIds.every((id) => id === 'local-pty-1')).toBe(true)
    } finally {
      binding.dispose()
    }
  })
})
