import { describe, expect, it } from 'vitest'
import {
  countLiveDaemonSessions,
  type ListSessionsResult
} from '../../protocol/daemon-rpc-contract'
import {
  countEndedDaemonRelays,
  countRunningDaemonWork,
  daemonRelayOutputCollected
} from '../../protocol/daemon-running-work'
import type { SessionInfo } from '../../protocol/daemon-session-info'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the count reads only isAlive.
const session = (isAlive: boolean) => ({ isAlive }) as SessionInfo

describe('daemon live session count', () => {
  it('counts live relays with live PTYs, so no stop or replace decision ends a running chat', () => {
    const sessions = [session(true), session(false), session(true)]
    expect(countLiveDaemonSessions({ sessions })).toBe(2)
    expect(countLiveDaemonSessions({ sessions, liveRelays: 0 })).toBe(2)
    expect(countLiveDaemonSessions({ sessions: [], liveRelays: 3 })).toBe(3)
    expect(countLiveDaemonSessions({ sessions, liveRelays: 3 })).toBe(5)
    expect(countLiveDaemonSessions({ sessions, liveRelays: -1 })).toBe(2)
  })
})

describe('daemon running work count (#57828)', () => {
  const sessions = [session(true), session(false)]

  it('counts live PTYs and running agents, not ended relays kept for collection', () => {
    expect(countRunningDaemonWork({ sessions: [] })).toBe(0)
    expect(countRunningDaemonWork({ sessions })).toBe(1)
    expect(countRunningDaemonWork({ sessions: [], liveRelays: 2, runningRelays: 0 })).toBe(0)
    expect(countRunningDaemonWork({ sessions, liveRelays: 3, runningRelays: 2 })).toBe(3)
    expect(countRunningDaemonWork({ sessions: [], liveRelays: 0, runningRelays: 0 })).toBe(0)
  })

  it('counts reported running agents even when held relays are not reported', () => {
    expect(countRunningDaemonWork({ sessions: [], runningRelays: 2 })).toBe(2)
  })

  it('is unknown when held relays do not say which still run', () => {
    expect(countRunningDaemonWork({ sessions: [], liveRelays: 1 })).toBeNull()
  })

  it('is unknown for invalid or inconsistent relay counts', () => {
    for (const counts of [
      { runningRelays: Number.NaN },
      { runningRelays: -1 },
      { runningRelays: 1.5 },
      { liveRelays: Number.NaN, runningRelays: 0 },
      { liveRelays: -1, runningRelays: 0 },
      { liveRelays: 2.5, runningRelays: 0 },
      { liveRelays: 0, runningRelays: 1 },
      { liveRelays: 1, runningRelays: 2 }
    ]) {
      expect(countRunningDaemonWork({ sessions: [], ...counts })).toBeNull()
    }
  })

  it('treats a null count as unknown, never as an absent one', async () => {
    const payloads = [
      { sessions: [], liveRelays: null, runningRelays: null },
      { sessions: [], liveRelays: null, runningRelays: 0 },
      { sessions: [], liveRelays: 0, runningRelays: null }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: malformed wire payloads.
    ] as unknown as ListSessionsResult[]
    for (const payload of payloads) {
      expect(countRunningDaemonWork(payload)).toBeNull()
    }
    const client = { request: () => Promise.reject(new Error('not asked')) }
    expect(await daemonRelayOutputCollected(client, payloads[0])).toBe(false)
    expect(await daemonRelayOutputCollected(client, { sessions: [] })).toBe(true)
    expect(await daemonRelayOutputCollected(client, { sessions: [], liveRelays: 0 })).toBe(true)
  })

  it('is unknown for an empty or malformed payload', () => {
    expect(countRunningDaemonWork(null)).toBeNull()
    expect(countRunningDaemonWork(undefined)).toBeNull()
    for (const payload of [{}, { sessions: null }, { sessions: 'none' }, { sessions: {} }]) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a malformed wire payload.
      expect(countRunningDaemonWork(payload as unknown as ListSessionsResult)).toBeNull()
    }
  })

  it('is unknown when a session does not say whether it is alive', () => {
    for (const isAlive of [1, 'true', undefined, null]) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a malformed wire session.
      const malformed = { isAlive } as unknown as SessionInfo
      expect(countRunningDaemonWork({ sessions: [session(false), malformed] })).toBeNull()
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a malformed wire session.
    expect(countRunningDaemonWork({ sessions: [null as unknown as SessionInfo] })).toBeNull()
  })

  it('counts ended relays a stop would discard, 0 when unknown', () => {
    expect(countEndedDaemonRelays({ sessions: [], liveRelays: 3, runningRelays: 1 })).toBe(2)
    expect(countEndedDaemonRelays({ sessions: [], liveRelays: 1 })).toBe(0)
    expect(countEndedDaemonRelays({ sessions: [], liveRelays: 1, runningRelays: 2 })).toBe(0)
  })
})
