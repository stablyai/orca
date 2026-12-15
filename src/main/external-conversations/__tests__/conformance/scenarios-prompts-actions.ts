// Prompt sequencing, restart, typed-code fallback, and member-answer scenarios (rows 7, 9, 11, 12a).
import type { ConformanceScenario } from './contract'

const APPROVAL_OPTIONS = [
  { id: 'allow', label: 'Allow' },
  { id: 'deny', label: 'Deny' }
] as const

export const PROMPT_ACTION_SCENARIOS: readonly ConformanceScenario[] = [
  {
    id: 'prompts.second-prompt-after-first',
    group: 'prompts',
    title: 'answering the first approval displays the next pending approval',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Run two guarded steps'
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_seq_1',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'First guarded command',
        options: APPROVAL_OPTIONS,
        nextPrompt: {
          promptId: 'p_seq_2',
          tool: 'Bash',
          summary: 'Second guarded command',
          options: APPROVAL_OPTIONS
        }
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_seq_1',
        optionId: 'allow'
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_seq_2',
        optionId: 'deny'
      }
    ],
    expect: [
      { kind: 'seam_prompt_answered', promptId: 'p_seq_1', optionId: 'allow', count: 1 },
      { kind: 'seam_prompt_answered', promptId: 'p_seq_2', optionId: 'deny', count: 1 }
    ]
  },
  {
    id: 'prompts.survives-restart',
    group: 'prompts',
    title: 'open prompt survives an app restart and can still be answered from chat',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Deploy after restart'
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_restart',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Run post-restart deploy',
        options: APPROVAL_OPTIONS
      },
      { kind: 'restart_adapter', sendSnapshot: true },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_restart',
        optionId: 'allow'
      }
    ],
    expect: [{ kind: 'seam_prompt_answered', promptId: 'p_restart', optionId: 'allow', count: 1 }]
  },
  {
    id: 'prompts.typed-code-fallback',
    group: 'prompts',
    title: 'no-button platforms offer a typed code prompt and accept the coded reply',
    needs: ['no-buttons'],
    fallback: 'prompts.card-posts-once',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Run database backup'
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_code',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Run pg_dump backup',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'inbound_typed_prompt_reply',
        actor: 'owner',
        promptId: 'p_code',
        optionIndex: 1
      }
    ],
    expect: [
      { kind: 'prompt_typed_code_offered', promptId: 'p_code' },
      { kind: 'seam_prompt_answered', promptId: 'p_code', optionId: 'allow', count: 1 }
    ]
  },
  {
    id: 'prompts.member-may-answer',
    group: 'prompts',
    title: 'invited member can answer a group prompt while a stranger is refused',
    needs: ['groups', 'buttons'],
    fallback: 'prompts.typed-code-fallback',
    setup: { members: ['member'] },
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'group' },
        mentionBot: true,
        text: 'Run shared build',
        bindThread: 't1'
      },
      {
        kind: 'agent_prompt',
        conversation: 'group_t1',
        promptId: 'p_member',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Build release artifacts',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'stranger',
        promptId: 'p_member',
        optionId: 'allow'
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'member',
        promptId: 'p_member',
        optionId: 'allow'
      }
    ],
    expect: [
      { kind: 'prompt_action_refused', promptId: 'p_member' },
      { kind: 'seam_prompt_answered', promptId: 'p_member', optionId: 'allow', count: 1 }
    ]
  }
]
