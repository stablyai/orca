import { describe, expect, it, vi } from 'vitest'
import { getPosixPtyProcessGroups, signalPosixPtyProcessGroups } from './posix-pty-process-groups'
import { IdlePtyTeardownRefusal } from './idle-pty-teardown-refusal'

// pid pgid tty state: an idle shell (100) and a worker (200) whose session id can't be read.
const table = ['100 100 pts/3 Ss', '200 200 pts/3 S'].join('\n')
const unreadableWorker = (pid: number): number | null => (pid === 200 ? null : 100)

describe('idle-guarded POSIX PTY teardown', () => {
  it('refuses when a member on the PTY has no readable session id', () => {
    expect(() => getPosixPtyProcessGroups(table, 100, 1, unreadableWorker, new Set([100]))).toThrow(
      IdlePtyTeardownRefusal
    )
  })
})

describe('POSIX PTY hang-up', () => {
  function hangUp(table: string[], signalProcessGroup = vi.fn()) {
    const signalProcess = vi.fn()
    const fallback = vi.fn()
    const done = signalPosixPtyProcessGroups(100, 'SIGKILL', fallback, {
      platform: 'linux',
      currentPid: 1,
      readProcessTable: async () => table.join('\n'),
      readProcessSessionId: async () => 100,
      rootSignal: 'SIGHUP',
      signalProcessGroup,
      signalProcess
    })
    return { done, signalProcessGroup, signalProcess, fallback }
  }

  it('force-kills detached groups and only hangs up the root', async () => {
    // A detached job (300) reparented away from the shell still shares its PTY session.
    const sweep = hangUp(['100 100 pts/3 Ss', '300 300 pts/3 S'])
    await sweep.done
    expect(sweep.signalProcessGroup.mock.calls).toEqual([[300]])
    expect(sweep.signalProcess.mock.calls).toEqual([[100, 'SIGHUP']])
    expect(sweep.fallback).not.toHaveBeenCalled()
  })

  it("force-kills a HUP-immune member of the root's own group", async () => {
    // x=$(nohup sleep 3007 &) leaves 150 in the shell's group, where a group hang-up would not reach it.
    const sweep = hangUp(['100 100 pts/3 Ss', '150 100 pts/3 S'])
    await sweep.done
    expect(sweep.signalProcessGroup).not.toHaveBeenCalled()
    expect(sweep.signalProcess.mock.calls).toEqual([
      [150, 'SIGKILL'],
      [100, 'SIGHUP']
    ])
  })
})
