// Turn UI conformance scenarios (design section 5.3, rows 14, 15, 25, 31).
import type { ConformanceScenario } from './contract'

export const TURN_UI_SCENARIOS: readonly ConformanceScenario[] = [
  {
    id: 'turn-ui.ack-added',
    group: 'turn-ui',
    title: 'inbound message gets an acknowledgement reaction',
    needs: ['reactions-add'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Check queue health'
      }
    ],
    expect: [{ kind: 'ack_reaction', state: 'added' }]
  },
  {
    id: 'turn-ui.ack-on-and-off',
    group: 'turn-ui',
    title: 'acknowledgement reaction is added on intake and removed when the turn settles',
    needs: ['reactions-remove'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Check queue depth'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'Queue depth is zero.'
      },
      {
        kind: 'agent_turn_ended',
        conversation: 'dm_owner',
        turnId: 1,
        stopReason: 'success',
        stateOnly: true
      }
    ],
    expect: [{ kind: 'ack_reaction', state: 'added_and_removed' }]
  },
  {
    id: 'turn-ui.status-lifecycle',
    group: 'turn-ui',
    title: 'live status appears, updates with activity, and clears when the answer posts',
    needs: ['edit'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Run integration checks'
      },
      { kind: 'advance_clock', ms: 4_000 },
      {
        kind: 'agent_activity',
        conversation: 'dm_owner',
        text: 'Running database migrations'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'Integration checks passed.'
      },
      {
        kind: 'agent_turn_ended',
        conversation: 'dm_owner',
        turnId: 1,
        stopReason: 'success',
        stateOnly: true
      }
    ],
    expect: [
      {
        kind: 'status_lifecycle',
        appeared: true,
        updatedWith: 'Running database migrations',
        cleared: true
      },
      { kind: 'outbound_answer_count', count: 1, contains: 'Integration checks passed.' }
    ]
  },
  {
    id: 'turn-ui.stop-cancels-turn',
    group: 'turn-ui',
    title: 'Stop button cancels the running turn',
    needs: ['buttons'],
    fallback: 'commands.stop-word',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Start long benchmark'
      },
      {
        kind: 'agent_turn_started',
        conversation: 'dm_owner',
        turnId: 101
      },
      {
        kind: 'inbound_stop_action',
        actor: 'owner',
        statusIndex: 1
      }
    ],
    expect: [{ kind: 'seam_cancelled', exactCount: 1 }]
  },
  {
    id: 'turn-ui.stop-scoped-to-turn',
    group: 'turn-ui',
    title: 'Stop button scopes cancellation to its own turn id',
    needs: ['buttons'],
    fallback: 'commands.stop-word',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'First long job'
      },
      {
        kind: 'agent_turn_started',
        conversation: 'dm_owner',
        turnId: 101
      },
      {
        kind: 'inbound_stop_action',
        actor: 'owner',
        statusIndex: 1
      }
    ],
    expect: [{ kind: 'seam_cancelled', exactCount: 1, requireTurnId: 101 }]
  },
  {
    id: 'turn-ui.status-survives-restart-no-orphan',
    group: 'turn-ui',
    title: 'pre-restart status ref is swept after restart so no orphan status remains',
    needs: ['edit', 'remove'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Long job interrupted by restart'
      },
      { kind: 'stop_adapter' },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'Finished right as the app restarted.'
      },
      { kind: 'start_adapter' }
    ],
    expect: [
      { kind: 'no_orphan_status_after_restart' },
      { kind: 'outbound_answer_count', count: 1, contains: 'Finished right as the app restarted.' }
    ]
  }
]
