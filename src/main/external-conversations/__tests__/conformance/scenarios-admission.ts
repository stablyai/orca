// DM and access-control admission conformance scenarios (design section 5.3, rows 1, 6, 8, 17).
import type { ConformanceScenario } from './contract'

const ONE_HOUR_MS = 60 * 60 * 1_000

export const ADMISSION_DM_SCENARIOS: readonly ConformanceScenario[] = [
  {
    id: 'admission.owner-dm',
    group: 'admission',
    title: 'owner DM reaches the agent and returns the answer',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Summarize today’s deploy'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_owner',
        prose: 'All services deployed cleanly.'
      }
    ],
    expect: [
      { kind: 'seam_received', textIncludes: 'Summarize today’s deploy', role: 'owner' },
      { kind: 'outbound_answer_count', count: 1, contains: 'All services deployed cleanly.' }
    ]
  },
  {
    id: 'admission.member-dm',
    group: 'admission',
    title: 'invited member DM reaches the agent and returns the answer',
    setup: { members: ['member'] },
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'member',
        place: { kind: 'dm', actor: 'member' },
        text: 'Check release status'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'dm_member',
        prose: 'Release 2.4 is green.'
      }
    ],
    expect: [
      { kind: 'seam_received', textIncludes: 'Check release status', role: 'member' },
      { kind: 'outbound_answer_count', count: 1, contains: 'Release 2.4 is green.' }
    ]
  },
  {
    id: 'admission.stranger-notice-cooldown',
    group: 'admission',
    title: 'unauthorized sender gets at most one not-allowed notice per hour',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'stranger',
        place: { kind: 'dm', actor: 'stranger' },
        text: 'First unauthorized ask'
      },
      {
        kind: 'inbound_message',
        id: 'm2',
        actor: 'stranger',
        place: { kind: 'dm', actor: 'stranger' },
        text: 'Second unauthorized ask inside cooldown'
      },
      { kind: 'advance_clock', ms: ONE_HOUR_MS + 1_000 },
      {
        kind: 'inbound_message',
        id: 'm3',
        actor: 'stranger',
        place: { kind: 'dm', actor: 'stranger' },
        text: 'Third unauthorized ask after cooldown'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 0 },
      { kind: 'outbound_notice', noticeKind: 'not_allowed', count: 2 }
    ]
  },
  {
    id: 'admission.paused-bot-notice',
    group: 'admission',
    title: 'paused bot tells the asker it is paused and does not start a turn',
    setup: { paused: true },
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Run nightly checks'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 0 },
      { kind: 'outbound_notice', noticeKind: 'bot_paused', count: 1, contains: 'paused' }
    ]
  }
]
