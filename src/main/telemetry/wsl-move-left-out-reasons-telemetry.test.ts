import { expect, it } from 'vitest'
import { eventSchemas } from '#shared/telemetry/telemetry-event-registry'
import { WSL_MOVE_UNVERIFIABLE_REASON_VALUES } from '#shared/wsl-move/wsl-move-unverifiable-reason'
import { wslMoveOrchestratorEventProps } from './wsl-move-orchestrator-telemetry'
import { wslMoveOutcomeProps } from './wsl-move-telemetry'

const record = {
  distro: 'Ubuntu',
  state: { kind: 'pending' as const },
  attempts: 0,
  appVersion: '1.0.0',
  updatedAt: 0,
  answer: null
}

it('names each reason projects stayed for once, in one row, without their details', () => {
  const refused = [
    {
      kind: 'repo' as const,
      id: 'app',
      reason: 'outside-workspace-tabs',
      outsideWorkspaces: ['C:\\trees\\app-wt']
    },
    ...['saved-state-clash', 'saved-state-blocked', 'shared-automation-blocked'].flatMap((reason) =>
      ['one', 'two'].map((id) => ({ kind: 'repo' as const, id, reason, details: ['trees'] }))
    ),
    { kind: 'repo' as const, id: 'drive', reason: 'windows-drive' }
  ]
  const refusal = { outcome: 'refused' as const, code: 'wsl_move_nothing_new' as const, refused }
  const move = wslMoveOutcomeProps(refusal, { phase: null, bytesTotal: 0, durationMs: 0 })
  const orchestrator = wslMoveOrchestratorEventProps('timer', record, refusal)
  for (const row of [move, orchestrator]) {
    expect(row.left_out_reasons).toEqual([
      'outside_workspace_tabs',
      'saved_state_blocked',
      'shared_automation_blocked',
      'saved_state_clash'
    ])
    expect(JSON.stringify(row)).not.toContain('trees')
  }
  expect(eventSchemas.wsl_move.safeParse(move).success).toBe(true)
  expect(eventSchemas.wsl_move_orchestrator.safeParse(orchestrator).success).toBe(true)
})

it('sends rows with every reason of a terminal and folder it could not take', () => {
  const refusal = {
    outcome: 'refused' as const,
    code: 'wsl_move_terminals_blocked' as const,
    blockers: [
      {
        kind: 'unverifiable' as const,
        ids: WSL_MOVE_UNVERIFIABLE_REASON_VALUES.map((_reason, index) => `pane-${index}`),
        actions: ['wait' as const],
        causes: Object.fromEntries(
          WSL_MOVE_UNVERIFIABLE_REASON_VALUES.map((reason, index) => [`pane-${index}`, reason])
        )
      }
    ],
    refused: (['other', 'moved_by_this_orca', 'other'] as const).map((conflictWith, index) => ({
      kind: 'repo' as const,
      id: `trees-${index}`,
      reason: 'host-path-conflict',
      conflictWith
    }))
  }
  const move = wslMoveOutcomeProps(refusal, { phase: null, bytesTotal: 0, durationMs: 0 })
  const orchestrator = wslMoveOrchestratorEventProps('timer', record, refusal)
  for (const row of [move, orchestrator]) {
    expect(row.unverifiable_reasons).toEqual([...WSL_MOVE_UNVERIFIABLE_REASON_VALUES])
    expect(row.path_conflict_with).toEqual(['moved_by_this_orca', 'other'])
    expect(JSON.stringify(row)).not.toMatch(/pane-|trees-/)
  }
  expect(eventSchemas.wsl_move.safeParse(move).success).toBe(true)
  expect(eventSchemas.wsl_move_orchestrator.safeParse(orchestrator).success).toBe(true)
})
