import { describe, expect, it } from 'vitest'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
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
    ['a wait for an earlier move', ownMove({ waits: 5 })]
  ])('says nothing after %s', (_name, record) => {
    expect(wslMoveOrchestratorLine(record, undefined, host)).toBeNull()
    expect(wslMoveOfflineStatus(record)).toBeNull()
  })

  it.each([
    ['tries that paused nothing', ownMove({ retries: 3 })],
    ['tries that paused terminals', ownMove({}, 2)]
  ])('says so, and why in the project menu, after repeated %s', (_name, record) => {
    expect(wslMoveOrchestratorLine(record, undefined, host)?.kind).toBe('waiting')
    expect(wslMoveOfflineStatus(record)).toContain('The server did not start.')
  })
})
