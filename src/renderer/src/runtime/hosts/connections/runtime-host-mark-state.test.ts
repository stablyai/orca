// #54432: a host Orca never dialed reads muted "not connected", not the red "disconnected".
import { describe, expect, it } from 'vitest'
import type { RuntimeHostStatusSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeHostConnectionStateForEntry } from './runtime-host-connection-state'
import { isNeverAttemptedRuntimeHostEntry, runtimeHostMarkState } from './runtime-host-mark-state'

function snapshot(overrides: Partial<RuntimeHostStatusSnapshot> = {}): RuntimeHostStatusSnapshot {
  return {
    environmentId: 'wsl:ubuntu',
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    status: null,
    verification: 'unavailable',
    transport: 'unknown',
    ...overrides
  }
}

function markFor(
  entrySnapshot: RuntimeHostStatusSnapshot,
  wslState?: Parameters<typeof runtimeHostMarkState>[2]
) {
  const entry = { snapshot: entrySnapshot, status: null }
  return runtimeHostMarkState(
    runtimeHostConnectionStateForEntry(entry),
    isNeverAttemptedRuntimeHostEntry(entry),
    wslState
  )
}

describe('runtime host mark state', () => {
  it('maps a never-dialed host to not-attempted while Connect still sees it disconnected', () => {
    const entry = { snapshot: snapshot(), status: null }
    expect(runtimeHostConnectionStateForEntry(entry)).toBe('disconnected')
    expect(markFor(snapshot())).toBe('not-attempted')
    expect(markFor(snapshot(), 'distro-stopped')).toBe('not-attempted')
    expect(markFor(snapshot(), 'closed')).toBe('not-attempted')
  })

  it('shows a spinner while the launch connect runs', () => {
    expect(markFor(snapshot(), 'connecting')).toBe('connecting')
  })

  it('stays red after a failed attempt or lost contact', () => {
    expect(markFor(snapshot(), 'failed')).toBe('disconnected')
    expect(markFor(snapshot({ transport: 'disconnected' }))).not.toBe('not-attempted')
    expect(markFor(snapshot({ verification: 'blocked' }))).toBe('disconnected')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its presence is read
    const lastAnswer = {} as RuntimeStatus
    expect(
      isNeverAttemptedRuntimeHostEntry({ snapshot: snapshot({ status: lastAnswer }), status: null })
    ).toBe(false)
  })

  it('leaves a connected host alone', () => {
    expect(runtimeHostMarkState('connected', false, undefined)).toBe('connected')
  })
})
