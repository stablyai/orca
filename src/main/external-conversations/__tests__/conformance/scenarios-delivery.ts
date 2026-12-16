// Delivery conformance scenarios (design section 5.3, rows 16, 21, 22, 31, 34).
import type { ConformanceScenario } from './contract'

const LONG_REPORT_END = 'END_OF_LONG_CONFORMANCE_REPORT'
const LONG_REPORT_BODY = `${Array.from({ length: 700 }, (_, i) => `Line ${String(i + 1).padStart(4, '0')}: build artifact verified cleanly.`).join('\n')}\n${LONG_REPORT_END}`
// Fixed past UTC timestamp so `zonedResetTime` formats without a relative weekday ("3:00 PM UTC").
const FIXED_RESET_AT_MS = Date.UTC(2026, 10, 1, 15, 0, 0)

export const DELIVERY_SCENARIOS: readonly ConformanceScenario[] = [
  {
    id: 'delivery.mid-turn-steering',
    group: 'delivery',
    title: 'a message sent mid-turn reaches the running turn immediately',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Start full repo audit'
      },
      {
        kind: 'agent_turn_started',
        conversation: 'dm_owner',
        turnId: 200
      },
      {
        kind: 'inbound_message',
        id: 'm2',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Focus only on auth module'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 2 },
      {
        kind: 'seam_received',
        textIncludes: 'Focus only on auth module',
        inTurn: true,
        sameConversationAs: 0
      }
    ]
  },
  {
    id: 'delivery.answer-posts-once-across-crash',
    group: 'delivery',
    title: 'answer posts once even across a restart between platform send and journal ack',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Generate quarterly digest'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'Quarterly digest: revenue up 14 percent.',
        failJournalSentOnce: true
      },
      { kind: 'restart_adapter' }
    ],
    expect: [
      {
        kind: 'outbound_answer_count',
        count: 1,
        contains: 'Quarterly digest: revenue up 14 percent.'
      }
    ]
  },
  {
    id: 'delivery.worker-report-live',
    group: 'delivery',
    title: 'worker report turn-ended delivers its message to the conversation',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Start background worker'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'Worker dispatched.'
      },
      {
        kind: 'agent_turn_ended',
        conversation: 'dm_owner',
        turnId: 300,
        stopReason: 'success',
        origin: 'delivery',
        lastAssistantMessage: 'Background worker completed all 12 checks.'
      }
    ],
    expect: [
      {
        kind: 'outbound_answer_count',
        count: 1,
        contains: 'Background worker completed all 12 checks.'
      }
    ]
  },
  {
    id: 'delivery.outbox-report-drains-after-restart',
    group: 'delivery',
    title: 'outbox report queued while the adapter is stopped posts once it starts',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Kick off nightly job'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'Nightly job running.'
      },
      { kind: 'stop_adapter' },
      {
        kind: 'agent_enqueue_report_offline',
        conversation: 'dm_owner',
        replyId: 'offline_rep_1',
        text: 'Offline nightly report delivered on reconnect.',
        turnId: 400
      },
      { kind: 'start_adapter' }
    ],
    expect: [
      {
        kind: 'outbound_answer_count',
        count: 1,
        contains: 'Offline nightly report delivered on reconnect.'
      }
    ]
  },
  {
    id: 'delivery.worker-report-survives-stop',
    group: 'delivery',
    title: 'worker report still posts when outbox enqueue transiently fails before restart',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Watch release pipeline'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'Watching pipeline.'
      },
      {
        kind: 'agent_turn_ended',
        conversation: 'dm_owner',
        turnId: 410,
        stopReason: 'success',
        origin: 'delivery',
        lastAssistantMessage: 'Pipeline finished while journal was busy.',
        failJournalEnqueueOnce: true
      },
      { kind: 'restart_adapter' }
    ],
    expect: [
      {
        kind: 'outbound_answer_count',
        count: 1,
        contains: 'Pipeline finished while journal was busy.'
      }
    ]
  },
  {
    id: 'delivery.bot-reply-mid-turn-ordered',
    group: 'delivery',
    title: 'mid-turn bot replies post before the final answer and in order',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Run two-stage verification'
      },
      {
        kind: 'agent_bot_reply',
        conversation: 'dm_owner',
        replyId: 'rep_stage_1',
        text: 'Stage 1: lint and typecheck green.',
        turnId: 600
      },
      {
        kind: 'agent_bot_reply',
        conversation: 'dm_owner',
        replyId: 'rep_stage_2',
        text: 'Stage 2: unit suite green.',
        turnId: 601
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'Verification complete: ready to ship.'
      }
    ],
    expect: [
      {
        kind: 'outbound_answers_in_order',
        texts: [
          'Stage 1: lint and typecheck green.',
          'Stage 2: unit suite green.',
          'Verification complete: ready to ship.'
        ]
      }
    ]
  },
  {
    id: 'delivery.long-answer-splits-or-attaches',
    group: 'delivery',
    title: 'long answer is split or attached without losing trailing content',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Print full verification log'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: LONG_REPORT_BODY
      }
    ],
    expect: [{ kind: 'outbound_long_answer_complete', endMarker: LONG_REPORT_END }]
  },
  {
    id: 'delivery.post-first-to-owner',
    group: 'delivery',
    title:
      'post-first reaches the paired owner DM without any prior inbound message and deduplicates retries',
    needs: ['postFirst'],
    steps: [
      {
        kind: 'post_to_owner',
        postId: 'post_first_digest_1',
        text: 'Morning digest ready: all checks green.'
      },
      {
        kind: 'post_to_owner',
        postId: 'post_first_digest_1',
        text: 'Morning digest ready: all checks green.'
      }
    ],
    expect: [
      {
        kind: 'outbound_answer_count',
        count: 1,
        contains: 'Morning digest ready: all checks green.'
      }
    ]
  },
  {
    id: 'delivery.typed-failure-prints-reset-time',
    group: 'delivery',
    title: 'usage-limit failure posts a notice that includes the reset time',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Audit dependencies'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        outcome: 'failed',
        failure: {
          category: 'usage_limit',
          agentName: 'Claude',
          timeZone: 'UTC',
          resetsAt: FIXED_RESET_AT_MS
        }
      }
    ],
    expect: [{ kind: 'outbound_answer_count', count: 1, contains: '3:00 PM UTC' }]
  }
]
