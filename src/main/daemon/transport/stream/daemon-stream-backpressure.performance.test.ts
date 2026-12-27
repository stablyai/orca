import { describe, expect, it } from 'vitest'
import { DaemonStreamBackpressure } from './daemon-stream-backpressure'
import { SessionProducerPause } from '../../sessions/session-producer-pause'

// Guards #51089: per-session pausing must not re-send pauses to paused floods or exited sessions on each unrelated update.
describe('DaemonStreamBackpressure pause calls', () => {
  it.each([300, 3_000])(
    'an unrelated update makes no pause calls with %i quiet sessions and 10 paused floods',
    (quietSessions) => {
      let pauseCalls = 0
      const backpressure = new DaemonStreamBackpressure(
        () => {
          pauseCalls += 1
        },
        () => false
      )
      const queued = new Map<string, number>()
      for (let i = 0; i < quietSessions; i++) {
        queued.set(`quiet-${i}`, 100)
      }
      for (let i = 0; i < 10; i++) {
        queued.set(`flood-${i}`, 200 * 1024)
      }
      backpressure.setQueued('client', queued)
      expect(pauseCalls).toBe(10)

      queued.set('quiet-0', 101)
      backpressure.setQueued('client', queued)
      expect(pauseCalls).toBe(10)
    }
  )

  it.each([300, 3_000])(
    'a detach and reattach rescan no backlogs with %i queued sessions, and the producer re-pauses',
    (queuedSessions) => {
      let visits = 0
      let pauseCalls = 0
      let viewer: true | 'detached' = true
      const producer = new SessionProducerPause({ pause: () => {}, resume: () => {} })
      const backpressure: DaemonStreamBackpressure = new DaemonStreamBackpressure(
        (_sessionId, isPaused, onStall) => {
          if (!isPaused) {
            return producer.resumeClient('stream')
          }
          pauseCalls += 1
          return producer.pause('stream', viewer, onStall)
        },
        () => {
          visits += 1
          return false
        },
        () => backpressure.refresh()
      )
      const queued = new Map<string, number>([['tui', 200 * 1024]])
      for (let i = 0; i < queuedSessions; i++) {
        queued.set(`quiet-${i}`, 100)
      }
      backpressure.setQueued('client', queued)
      const afterPausing = visits

      viewer = 'detached'
      producer.release({ resume: true, reason: 'released' })
      viewer = true
      producer.noteViewerAttached(true)
      expect(visits).toBe(afterPausing)

      backpressure.setQueued('client', queued)
      expect(pauseCalls).toBe(2)
    }
  )
})
