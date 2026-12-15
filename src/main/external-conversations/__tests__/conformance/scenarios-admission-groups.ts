// Group, thread, teammate-context, and bot-relay admission conformance scenarios (rows 2, 3, 5, 27).
import type { ConformanceScenario } from './contract'

export const ADMISSION_GROUP_SCENARIOS: readonly ConformanceScenario[] = [
  {
    id: 'admission.group-mention-opens-thread',
    group: 'admission',
    title: 'group mention opens a thread while unmentioned group chatter is ignored',
    needs: ['groups', 'threads'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'group' },
        text: 'Unmentioned group chatter'
      },
      {
        kind: 'inbound_message',
        id: 'm2',
        actor: 'owner',
        place: { kind: 'group' },
        mentionBot: true,
        text: 'Investigate checkout latency',
        bindThread: 't1'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'group_t1',
        prose: 'Checkout p95 is back to 120 ms.'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 1 },
      { kind: 'seam_received', textIncludes: 'Investigate checkout latency', role: 'owner' },
      { kind: 'outbound_answer_count', count: 1, contains: 'Checkout p95 is back to 120 ms.' }
    ]
  },
  {
    id: 'admission.thread-followup-no-mention',
    group: 'admission',
    title: 'follow-up in an active thread routes to the same conversation without re-mention',
    needs: ['groups', 'threads'],
    fallback: 'admission.owner-dm',
    setup: { members: ['member'] },
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'group' },
        mentionBot: true,
        text: 'Open deploy thread',
        bindThread: 't1'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'group_t1',
        prose: 'Deploy thread opened.'
      },
      {
        kind: 'inbound_message',
        id: 'm2',
        actor: 'member',
        place: { kind: 'group', thread: 't1' },
        text: 'Check staging logs too'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 2 },
      {
        kind: 'seam_received',
        textIncludes: 'Check staging logs too',
        role: 'member',
        sameConversationAs: 0
      }
    ]
  },
  {
    id: 'admission.teammate-context',
    group: 'admission',
    title: 'teammate lines posted in a thread reach the next authorized turn as context',
    needs: ['groups', 'threads'],
    fallback: 'admission.owner-dm',
    setup: { members: ['member'] },
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'group' },
        mentionBot: true,
        text: 'Start incident triage',
        bindThread: 't1'
      },
      {
        kind: 'agent_fill_answer',
        conversation: 'group_t1',
        prose: 'Triage started.'
      },
      {
        kind: 'inbound_message',
        id: 'm2',
        actor: 'stranger',
        place: { kind: 'group', thread: 't1' },
        text: 'Redis memory crossed 92 percent on node-b'
      },
      {
        kind: 'inbound_message',
        id: 'm3',
        actor: 'member',
        place: { kind: 'group', thread: 't1' },
        text: 'What should we scale first?'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 2 },
      {
        kind: 'seam_received',
        textIncludes: 'What should we scale first?',
        teammateContextIncludes: 'Redis memory crossed 92 percent on node-b'
      }
    ]
  },
  {
    id: 'admission.other-bot-ignored',
    group: 'admission',
    title: 'group message addressing another bot is left alone',
    needs: ['groups'],
    fallback: 'admission.owner-dm',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'group' },
        mentionOtherBot: true,
        text: 'Run billing export'
      }
    ],
    expect: [
      { kind: 'seam_message_count', count: 0 },
      { kind: 'outbound_answer_count', count: 0 }
    ]
  },
  {
    id: 'admission.bot-relay-cap',
    group: 'admission',
    title: 'platform bot-to-bot turns stop after the 6-turn relay cap',
    needs: ['groups', 'hearsBots'],
    fallback: 'delivery.worker-report-live',
    steps: [
      {
        kind: 'inbound_message',
        id: 'b1',
        actor: 'other_bot',
        place: { kind: 'group' },
        mentionBot: true,
        text: 'Relay turn 1',
        bindThread: 't1'
      },
      {
        kind: 'inbound_message',
        id: 'b2',
        actor: 'other_bot',
        place: { kind: 'group', thread: 't1' },
        mentionBot: true,
        text: 'Relay turn 2'
      },
      {
        kind: 'inbound_message',
        id: 'b3',
        actor: 'other_bot',
        place: { kind: 'group', thread: 't1' },
        mentionBot: true,
        text: 'Relay turn 3'
      },
      {
        kind: 'inbound_message',
        id: 'b4',
        actor: 'other_bot',
        place: { kind: 'group', thread: 't1' },
        mentionBot: true,
        text: 'Relay turn 4'
      },
      {
        kind: 'inbound_message',
        id: 'b5',
        actor: 'other_bot',
        place: { kind: 'group', thread: 't1' },
        mentionBot: true,
        text: 'Relay turn 5'
      },
      {
        kind: 'inbound_message',
        id: 'b6',
        actor: 'other_bot',
        place: { kind: 'group', thread: 't1' },
        mentionBot: true,
        text: 'Relay turn 6'
      },
      {
        kind: 'inbound_message',
        id: 'b7',
        actor: 'other_bot',
        place: { kind: 'group', thread: 't1' },
        mentionBot: true,
        text: 'Relay turn 7 should stop'
      }
    ],
    expect: [{ kind: 'seam_message_count', count: 6 }]
  }
]
