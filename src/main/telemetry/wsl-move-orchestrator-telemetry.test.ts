import { describe, expect, it } from 'vitest'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import type { WslMoveOrchestratorEvent } from '../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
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

describe("the orchestrator's event rows", () => {
  it.each<[WslMoveOrchestratorEvent, string]>([
    [{ kind: 'away-wait', presence: 'idle-unreadable' }, 'away_wait'],
    [{ kind: 'notice-shown' }, 'notice_shown'],
    [{ kind: 'notice-seen' }, 'notice_seen'],
    [{ kind: 'host-unverified' }, 'host_unverified']
  ])('report %o as a valid row', (event, transition) => {
    const props = wslMoveOrchestratorEventProps('timer', record, undefined, event)
    expect(props.transition).toBe(transition)
    expect(eventSchemas.wsl_move_orchestrator.safeParse(props).success).toBe(true)
  })
})

describe('a pause refusal', () => {
  const observed = { phase: null, bytesTotal: 0, durationMs: 0 }

  it.each([
    [{ pauseReason: 'chat_unproven' as const, reasons: ['/home/me/app'] }, 'chat_unproven'],
    [{ detail: 'threw at /home/me/app' }, 'other']
  ])('reports %o in both rows as %s only', (extra, reason) => {
    const refusal = {
      outcome: 'refused' as const,
      code: 'wsl_move_pause_failed' as const,
      ...extra
    }
    const move = wslMoveOutcomeProps(refusal, observed)
    const orchestrator = wslMoveOrchestratorEventProps('timer', record, refusal)
    for (const row of [move, orchestrator]) {
      expect(row.pause_reason).toBe(reason)
      expect(JSON.stringify(row)).not.toContain('/home/me')
    }
    expect(eventSchemas.wsl_move.safeParse(move).success).toBe(true)
    expect(eventSchemas.wsl_move_orchestrator.safeParse(orchestrator).success).toBe(true)
  })

  it('leaves the reason off every other refusal', () => {
    const refusal = { outcome: 'refused' as const, code: 'wsl_move_scope_changed' as const }
    expect(wslMoveOutcomeProps(refusal, observed)).not.toHaveProperty('pause_reason')
    expect(wslMoveOrchestratorEventProps('timer', record, refusal)).not.toHaveProperty(
      'pause_reason'
    )
  })
})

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
