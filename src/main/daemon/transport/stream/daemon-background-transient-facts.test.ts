import { describe, expect, it } from 'vitest'
import type { DaemonTransientFact } from '../../protocol/daemon-stream-events'
import { BackgroundTransientFactRelay } from './daemon-background-transient-facts'

const SESSION = 'session-2031'
// A subscriber's last write repeats its DECSET; the shell's command mark and split prompt color follow.
const LAST_WRITE = '\x1b[?2031h\x1b]133;D;137\x07\x1b['

function relayWithFacts() {
  const facts: DaemonTransientFact['kind'][] = []
  const relay = new BackgroundTransientFactRelay((_sessionId, fact) => facts.push(fact.kind))
  return { relay, facts2031: () => facts.filter((kind) => kind.startsWith('2031')) }
}

describe('a retired mode-2031 subscriber while the daemon scans', () => {
  it('drops the DECSET it deferred on an unfinished tail when it holds scan authority', () => {
    const { relay, facts2031 } = relayWithFacts()
    relay.setSessionBackground(SESSION, true)
    relay.onSessionData(SESSION, LAST_WRITE)

    relay.cancelPendingMode2031Subscribe(SESSION)
    relay.onSessionData(SESSION, '31m$ ')
    expect(facts2031()).toEqual([])
  })

  it('still resolves a 2031 sequence split across the retirement', () => {
    const { relay, facts2031 } = relayWithFacts()
    relay.setSessionBackground(SESSION, true)
    relay.onSessionData(SESSION, '\x1b]133;D;137\x07\x1b[?20')

    relay.cancelPendingMode2031Subscribe(SESSION)
    relay.onSessionData(SESSION, '31h')
    expect(facts2031()).toEqual(['2031-subscribe'])
  })

  it('hands main no retired decision when scan authority returns', () => {
    const { relay } = relayWithFacts()
    // Main scans; the daemon only shadows the bytes for a later handoff.
    relay.onSessionData(SESSION, LAST_WRITE)
    expect(relay.getMode2031ReplyScanState(SESSION).pendingSubscribe).toBe(true)

    relay.cancelPendingMode2031Subscribe(SESSION)
    expect(relay.getMode2031ReplyScanState(SESSION)).toEqual({
      tail: '\x1b[',
      pendingSubscribe: false
    })
  })
})
