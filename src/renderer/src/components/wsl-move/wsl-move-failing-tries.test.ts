import { describe, expect, it } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveFailureReason } from './wsl-move-failing-tries'
import { wslMoveOfflineStatus } from './wsl-move-offline-status'
import { wslMoveOrchestratorLine } from './wsl-move-orchestrator-copy'

const host = {
  connection: 'off',
  connectOnLaunch: true,
  failure: null,
  hasMovableProjects: true
} as const

const ownMove = (
  backoff: { retries?: number; waits?: number },
  attempts = 0
): WslMoveOrchestratorRecord => ({
  distro: 'Ubuntu',
  state: {
    kind: 'backoff',
    nextAttemptAt: 1,
    reason: 'wsl_move_host_unavailable',
    error: 'The server did not start.',
    ...backoff
  },
  attempts,
  appVersion: '1.0.0',
  updatedAt: 0
})

describe("a move Orca started that doesn't work", () => {
  it.each([
    ['a hiccup', ownMove({ retries: 2 })],
    ['one try that paused terminals', ownMove({}, 1)],
    ['a wait for an earlier move', ownMove({ waits: 5 }, 2)]
  ])('says nothing after %s', (_name, record) => {
    expect(wslMoveOrchestratorLine(record, undefined, host)).toBeNull()
    expect(wslMoveOfflineStatus(record)).toBeNull()
  })

  it('says that Windows could not be asked only when the user asked for the move', () => {
    const state = {
      kind: 'backoff',
      nextAttemptAt: 1,
      reason: 'wsl_move_distro_unverified',
      retries: 5
    } as const
    const record = { ...ownMove({}), state }
    expect(wslMoveOrchestratorLine(record, undefined, host)).toBeNull()
    expect(wslMoveOrchestratorLine({ ...record, userAsked: true }, undefined, host)).toHaveProperty(
      'detail'
    )
  })

  it('says on a connected host that the move the user asked for waits for an earlier one', () => {
    const state = {
      kind: 'backoff',
      nextAttemptAt: 1,
      reason: 'wsl_move_already_in_flight',
      waits: 1
    } as const
    const record = { ...ownMove({}), state }
    const connected = { ...host, connection: 'connected' } as const
    expect(
      wslMoveOrchestratorLine({ ...record, userAsked: true }, undefined, connected)?.kind
    ).toBe('waiting')
    expect(wslMoveOrchestratorLine(record, undefined, connected)).toBeNull()
  })

  it.each([
    ['tries that paused nothing', ownMove({ retries: 3 })],
    ['tries that paused terminals', ownMove({}, 2)]
  ])('says so, and why in the project menu, after repeated %s', (_name, record) => {
    expect(wslMoveOrchestratorLine(record, undefined, host)?.kind).toBe('waiting')
    expect(wslMoveOfflineStatus(record)).toContain('The server did not start.')
  })

  it("doesn't call a try that finished an earlier move a failure", () => {
    const record: WslMoveOrchestratorRecord = {
      ...ownMove({}),
      state: { kind: 'backoff', nextAttemptAt: 1, reason: 'wsl_move_finished_earlier_move' },
      userAsked: true
    }
    const connected = { ...host, connection: 'connected' } as const
    expect(wslMoveOrchestratorLine(record, undefined, connected)?.text).toMatch(/^Orca finished/)
    const nothingLeft = { ...connected, hasMovableProjects: false }
    expect(wslMoveOrchestratorLine(record, undefined, nothingLeft)).toBeNull()
  })

  it.each([
    ['wsl_move_scope_changed', 'unsaved-text-not-kept'],
    ['wsl_move_scope_changed', 'earlier-move-waits-for-text'],
    ['wsl_move_host_unavailable', 'destination_changed']
  ])('gives a reason for %s only when its detail tells which one', (reason, detail) => {
    const backoff = { kind: 'backoff', nextAttemptAt: 1, reason, retries: 3 } as const
    const bare = wslMoveFailureReason(backoff, 'Ubuntu')
    const told = wslMoveFailureReason({ ...backoff, detail }, 'Ubuntu')
    expect(bare).toBeNull()
    expect(told).toBeTruthy()
  })
})
