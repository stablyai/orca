import { describe, expect, it } from 'vitest'
import type {
  RuntimeEnvironmentStatus,
  RuntimeHostStatusSnapshot
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  computerConnection,
  computerEngineState,
  settledComputerConnection
} from './quibo-computer-connection'

const ANSWER: RuntimeStatus = {
  runtimeId: 'mini',
  rendererGraphEpoch: 0,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}

function entry(
  snapshot: Pick<RuntimeHostStatusSnapshot, 'verification' | 'transport' | 'status'>
): RuntimeEnvironmentStatus {
  return {
    status: snapshot.verification === 'verified' ? snapshot.status : null,
    checkedAt: 1,
    snapshot: { environmentId: 'mini', pairingRevision: 1, sequence: 1, checkedAt: 1, ...snapshot }
  }
}

function cardState(status: RuntimeEnvironmentStatus | undefined, graceOver: boolean): string {
  const connection = settledComputerConnection(computerConnection(status), graceOver)
  return computerEngineState(connection, false, false)
}

describe('what a computer with no reading says', () => {
  it('is checking only until the computer first answers', () => {
    const firstDial = entry({ verification: 'checking', transport: 'connecting', status: null })
    expect(cardState(undefined, false)).toBe('checking')
    expect(cardState(firstDial, false)).toBe('checking')
    expect(cardState(firstDial, true)).toBe('checking')
  })

  it('is reconnecting after a lost link, then unreachable once the grace time is over', () => {
    const lost = entry({ verification: 'unavailable', transport: 'disconnected', status: ANSWER })
    const redialing = entry({ verification: 'checking', transport: 'connecting', status: ANSWER })
    for (const status of [lost, redialing]) {
      expect(cardState(status, false)).toBe('reconnecting')
      expect(cardState(status, true)).toBe('unreachable')
    }
  })

  it('is unreachable at once when the runtime gives up on the computer', () => {
    const neverReached = entry({ verification: 'unavailable', transport: 'unknown', status: null })
    const refused = entry({ verification: 'blocked', transport: 'ready', status: null })
    expect(cardState(neverReached, false)).toBe('unreachable')
    expect(cardState(refused, false)).toBe('unreachable')
  })

  it('ignores an expired grace time once the computer is back', () => {
    const back = entry({ verification: 'verified', transport: 'ready', status: ANSWER })
    expect(settledComputerConnection(computerConnection(back), true)).toBe('connected')
  })
})
