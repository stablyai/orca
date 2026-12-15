import { describe, expect, it } from 'vitest'
import { getPosixPtyProcessGroups } from './posix-pty-process-groups'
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

  it('still excludes that member when no idle check is asked for', () => {
    expect(getPosixPtyProcessGroups(table, 100, 1, unreadableWorker)).toEqual([100])
  })
})
