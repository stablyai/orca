import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../db/orchestration-db'
import type { HotelMailTrafficFrame } from '../../../../shared/orchestration/hotel/hotel-mail-traffic'
import type { CrewChanges } from '../crew/crew-changes'
import { subscribeHotelMailTraffic } from './hotel-mail-traffic-stream'

let directory: string
let db: OrchestrationDb
let notify: Parameters<CrewChanges['subscribe']>[0]

beforeEach(() => {
  vi.useFakeTimers()
  directory = mkdtempSync(join(tmpdir(), 'hotel-mail-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
})

afterEach(() => {
  vi.useRealTimers()
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

function subscribe(
  frames: HotelMailTrafficFrame[],
  getDb: () => OrchestrationDb | null = () => db
): () => void {
  return subscribeHotelMailTraffic(
    {
      getOrchestrationDb: getDb,
      orchestrationDbChanges: {
        subscribe: (listener) => {
          notify = listener
          return () => {}
        }
      },
      getTerminalPaneKey: (handle) => (handle === 'term_worker' ? 'tab-w:leaf-w' : null),
      getTerminalHandleForPaneKey: () => null
    },
    (frame) => frames.push(frame)
  )
}

function send(subject: string, type: 'status' | 'heartbeat' = 'status', body = 'b'): void {
  db.insertMessage({ from: 'term_lead', to: 'term_worker', subject, body, type })
}

describe('subscribeHotelMailTraffic', () => {
  it('claims ready only once the cursor is taken, and sends the first mail after it', () => {
    // No database open yet: nothing is claimed observed.
    let open: OrchestrationDb | null = null
    const frames: HotelMailTrafficFrame[] = []
    subscribe(frames, () => open)
    vi.advanceTimersByTime(2000)
    expect(frames).toEqual([])

    // A writer is mid-transaction when the database appears: still not ready.
    open = db
    db.db.exec('BEGIN')
    send('uncommitted when the stream looked')
    vi.advanceTimersByTime(500)
    expect(frames).toEqual([])
    db.db.exec('COMMIT')
    vi.advanceTimersByTime(500)
    expect(frames).toEqual([{ type: 'ready' }])

    // The first message stored after ready is delivered; what came before it is history.
    send('first after ready')
    notify(new Set(['traffic']))
    vi.runOnlyPendingTimers()
    expect(
      frames.flatMap((frame) => (frame.type === 'message' ? [frame.message.subject] : []))
    ).toEqual(['first after ready'])
  })

  it('sends only mail stored after it opens, never heartbeats, with bounded content', () => {
    send('history before the stream')
    const frames: HotelMailTrafficFrame[] = []
    const stop = subscribe(frames)
    expect(frames).toEqual([{ type: 'ready' }])

    send('fresh', 'status', 'x'.repeat(5000))
    send('pulse', 'heartbeat')
    notify(new Set(['traffic']))
    vi.runAllTimers()

    const messages = frames.flatMap((frame) => (frame.type === 'message' ? [frame.message] : []))
    expect(messages.map((message) => message.subject)).toEqual(['fresh'])
    const [fresh] = messages
    expect(fresh.body).toHaveLength(4000)
    expect(fresh.truncated).toBe(true)
    expect(fresh.to).toEqual({
      address: 'term_worker',
      location: { kind: 'terminal', handle: 'term_worker', paneKey: 'tab-w:leaf-w' }
    })

    // A repeated wake re-sends nothing; stopping ends delivery.
    notify(new Set(['traffic']))
    vi.runAllTimers()
    stop()
    send('after stop')
    notify(new Set(['traffic']))
    vi.runAllTimers()
    expect(frames.filter((frame) => frame.type === 'message')).toHaveLength(1)
  })

  it('reads a burst larger than one page across wakes without dropping any', () => {
    const frames: HotelMailTrafficFrame[] = []
    subscribe(frames)
    for (let i = 0; i < 450; i += 1) {
      send(`m${i}`)
    }
    notify(new Set(['traffic']))
    vi.runAllTimers()
    const subjects = frames.flatMap((frame) =>
      frame.type === 'message' ? [frame.message.subject] : []
    )
    expect(subjects).toHaveLength(450)
    expect(subjects.at(-1)).toBe('m449')
  })

  it('places a Run mailbox at its coordinator and a paired coordinator on its own computer', () => {
    const run = db.createRun({
      objective: 'relay',
      coordinatorHandle: 'term_old_coordinator',
      coordinatorPaneKey: 'tab-c:leaf-c'
    })
    const frames: HotelMailTrafficFrame[] = []
    subscribeHotelMailTraffic(
      {
        getOrchestrationDb: () => db,
        orchestrationDbChanges: {
          subscribe: (listener) => {
            notify = listener
            return () => {}
          }
        },
        getTerminalPaneKey: () => null,
        // The coordinator's pane now runs under a new handle.
        getTerminalHandleForPaneKey: (paneKey) =>
          paneKey === 'tab-c:leaf-c' ? 'term_coordinator' : null
      },
      (frame) => frames.push(frame)
    )
    db.insertMessage({ from: 'term_remote', to: `run:${run.id}`, subject: 'imported', body: '' })
    db.insertMessage({ from: 'peer:peerconv_x', to: 'term_remote', subject: 'from peer', body: '' })
    db.insertMessage({ from: 'term_remote', to: 'run:run_missing', subject: 'no run', body: '' })
    notify(new Set(['traffic']))
    vi.runAllTimers()
    const messages = frames.flatMap((frame) => (frame.type === 'message' ? [frame.message] : []))
    expect(messages.map((message) => message.to)).toEqual([
      {
        address: `run:${run.id}`,
        location: { kind: 'terminal', handle: 'term_coordinator', paneKey: 'tab-c:leaf-c' }
      },
      { address: 'term_remote' },
      { address: 'run:run_missing' }
    ])
    expect(messages[1]?.from).toEqual({ address: 'peer:peerconv_x', elsewhere: true })
  })

  it('leaves nothing listening when its first read fails', () => {
    const unsubscribe = vi.fn()
    vi.spyOn(db.db, 'prepare').mockImplementation(() => {
      throw new Error('disk I/O error')
    })
    expect(() =>
      subscribeHotelMailTraffic(
        {
          getOrchestrationDb: () => db,
          orchestrationDbChanges: { subscribe: () => unsubscribe },
          getTerminalPaneKey: () => null,
          getTerminalHandleForPaneKey: () => null
        },
        () => {}
      )
    ).toThrow('disk I/O error')
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
