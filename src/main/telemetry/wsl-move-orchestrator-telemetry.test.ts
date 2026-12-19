import { describe, expect, it } from 'vitest'
import { eventSchemas } from '../../shared/telemetry/telemetry-event-registry'
import type { WslMoveOrchestratorEvent } from '../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'
import { wslMoveOrchestratorEventProps } from './wsl-move-orchestrator-telemetry'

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
