// Perf contract: restored mail after a restart started one delivery pass per owed mailbox at once, so a
// fleet's recovery admitted every pass together (#52857).

import { afterEach, expect, it, vi } from 'vitest'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { offerMailToAnyAgent } from '../structured-pointer/restored-mail-admission'
import { RESTORED_MAIL_MAX_CHECKS, RestoredMailRedrive } from './restored-mail-redrive'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../../db/orchestration-db'

const openDbs = new Set<OrchestrationDb>()
const restoredHandles = new Set<string>()

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.doUnmock('../../../../native-chat/agent-session-wire/host/structured-agent-session-registry')
  vi.resetModules()
  for (const handle of restoredHandles) {
    offerMailToAnyAgent(handle)
  }
  restoredHandles.clear()
  for (const db of openDbs) {
    db.close()
  }
  openDbs.clear()
})

// Perf contract (#81273): a database opened after the chat host queues every Run and Dispatch mailbox, so
// ones a terminal owns, ahead of a running chat's, held that chat's mail back 0.5 s per eight.
it('does not make a running chat wait behind mailboxes no chat owns, and bounds the checks per tick', () => {
  vi.useFakeTimers()
  for (const [terminalOwned, ticks] of [
    [99, 1],
    [1_000, 4]
  ] as const) {
    const deliveredAtTick: number[] = []
    let tick = 0
    let checks = 0
    let busiestTick = 0
    const redrive = new RestoredMailRedrive({
      agent: (handle) => {
        busiestTick = Math.max(busiestTick, ++checks)
        return handle === 'run:chat' ? 'running' : 'none'
      },
      deliver: () => {
        deliveredAtTick.push(tick)
      },
      stopped: () => false,
      now: () => Date.now()
    })
    redrive.start([...Array.from({ length: terminalOwned }, (_, i) => `run:${i}`), 'run:chat'])
    while (vi.getTimerCount() > 0) {
      tick++
      checks = 0
      vi.advanceTimersToNextTimer()
    }
    expect(deliveredAtTick).toEqual([ticks])
    expect(busiestTick).toBeLessThanOrEqual(RESTORED_MAIL_MAX_CHECKS)
    expect(redrive.pending).toBe(0)
  }
})
