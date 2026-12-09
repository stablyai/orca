// #54432: a WSL host Orca never dialed reads neutral "not connected", not the red "disconnected".
import { describe, expect, it } from 'vitest'
import type { RuntimeHostStatusSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { WslHostConnectionState } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { runtimeHostConnectionStateForEntry } from './runtime-host-connection-state'
import { isNeverAskedRuntimeHostEntry, runtimeHostMarkState } from './runtime-host-mark-state'

// What the status owner records for a WSL host whose probe was refused before any dial.
function snapshot(overrides: Partial<RuntimeHostStatusSnapshot> = {}): RuntimeHostStatusSnapshot {
  return {
    environmentId: 'wsl:ubuntu',
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 0,
    status: null,
    verification: 'unavailable',
    transport: 'unknown',
    ...overrides
  }
}

function wslMark(entrySnapshot: RuntimeHostStatusSnapshot, state?: WslHostConnectionState) {
  const entry = { snapshot: entrySnapshot, status: null }
  return runtimeHostMarkState(
    runtimeHostConnectionStateForEntry(entry),
    isNeverAskedRuntimeHostEntry(entry),
    { state }
  )
}

describe('runtime host mark state', () => {
  it('shows a never-dialed WSL host as not connected while Connect still sees it disconnected', () => {
    expect(runtimeHostConnectionStateForEntry({ snapshot: snapshot(), status: null })).toBe(
      'disconnected'
    )
    expect(wslMark(snapshot())).toBe('not-connected')
    // A quiet refusal the launch connect took back stays neutral, no spinner.
    expect(wslMark(snapshot(), 'closed')).toBe('not-connected')
    // A stopped distro is neutral too, but says Start: focus never boots it.
    expect(wslMark(snapshot(), 'distro-stopped')).toBe('distro-stopped')
  })

  it('shows a distro that stopped after Orca connected as stopped, not red', () => {
    // Asked before (it connected), now disconnected: main's confirmed stop is no failure.
    expect(runtimeHostMarkState('disconnected', false, { state: 'distro-stopped' })).toBe(
      'distro-stopped'
    )
    // Lost contact without a confirmed stop stays red.
    for (const state of ['unverifiable', 'failed', 'closed', undefined] as const) {
      expect(runtimeHostMarkState('disconnected', false, { state })).toBe('disconnected')
    }
  })

  it('shows a connected WSL host as stopped once main confirms its distro stopped', () => {
    // A live stop leaves no runtime status entry, which reads 'checking', not disconnected.
    const noEntry = runtimeHostConnectionStateForEntry(undefined)
    expect(noEntry).toBe('checking')
    expect(runtimeHostMarkState('connected', false, { state: 'ready' })).toBe('connected')
    for (const connection of [noEntry, 'connected'] as const) {
      expect(runtimeHostMarkState(connection, false, { state: 'distro-stopped' })).toBe(
        'distro-stopped'
      )
      // Unconfirmed states keep the connected look.
      for (const state of ['unverifiable', 'reconnecting', 'closed', undefined] as const) {
        expect(runtimeHostMarkState(connection, false, { state })).toBe('connected')
      }
    }
  })

  it('shows a spinner while the launch connect runs', () => {
    expect(wslMark(snapshot(), 'connecting')).toBe('connecting')
  })

  it('stays red after a failed attempt, lost contact or a refusal', () => {
    expect(wslMark(snapshot(), 'failed')).toBe('disconnected')
    expect(wslMark(snapshot({ transport: 'disconnected' }))).not.toBe('not-connected')
    expect(wslMark(snapshot({ verification: 'blocked' }))).toBe('disconnected')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its presence is read
    const lastAnswer = {} as RuntimeStatus
    expect(
      isNeverAskedRuntimeHostEntry({ snapshot: snapshot({ status: lastAnswer }), status: null })
    ).toBe(false)
  })

  it('leaves SSH and paired servers on their existing marks', () => {
    const entry = { snapshot: snapshot(), status: null }
    expect(
      runtimeHostMarkState(
        runtimeHostConnectionStateForEntry(entry),
        isNeverAskedRuntimeHostEntry(entry),
        null
      )
    ).toBe('disconnected')
    expect(runtimeHostMarkState('connected', false, null)).toBe('connected')
  })
})
