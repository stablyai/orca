// Prompt card lifecycle conformance scenarios (design section 5.3, rows 9-10).
import type { ConformanceScenario } from './contract'

const APPROVAL_OPTIONS = [
  { id: 'allow', label: 'Allow' },
  { id: 'deny', label: 'Deny' }
] as const

export const PROMPT_LIFECYCLE_SCENARIOS: readonly ConformanceScenario[] = [
  {
    id: 'prompts.card-posts-once',
    group: 'prompts',
    title: 'duplicate seam prompt events post only one prompt card',
    needs: ['buttons'],
    fallback: 'prompts.typed-code-fallback',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Deploy canary'
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_once',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Run canary deploy script',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_once',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Run canary deploy script',
        options: APPROVAL_OPTIONS
      }
    ],
    expect: [{ kind: 'prompt_card', promptId: 'p_once', postedCount: 1, closed: false }]
  },
  {
    id: 'prompts.card-closes-on-answered-in-orca',
    group: 'prompts',
    title: 'open prompt card closes when answered in Orca',
    needs: ['buttons', 'edit'],
    fallback: 'prompts.answered-in-orca-rejects-chat-reply',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Run migrations'
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_orca',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Apply migration 042',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'agent_prompt_answered_in_orca',
        conversation: 'dm_owner',
        promptId: 'p_orca',
        answeredWith: 'Allow'
      }
    ],
    expect: [{ kind: 'prompt_card', promptId: 'p_orca', postedCount: 1, closed: true }]
  },
  {
    id: 'prompts.card-closes-on-replaced',
    group: 'prompts',
    title: 'open prompt card closes when superseded by a newer prompt',
    needs: ['buttons', 'edit'],
    fallback: 'prompts.replaced-rejects-old-reply',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Prepare release'
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_first',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Step one approval',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_second',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Step two approval',
        options: APPROVAL_OPTIONS
      }
    ],
    expect: [
      { kind: 'prompt_card', promptId: 'p_first', postedCount: 1, closed: true },
      { kind: 'prompt_card', promptId: 'p_second', postedCount: 1, closed: false }
    ]
  },
  {
    id: 'prompts.card-closes-on-turn-end',
    group: 'prompts',
    title: 'open prompt card closes when its turn ends',
    needs: ['buttons', 'edit'],
    fallback: 'prompts.turn-end-rejects-chat-reply',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Check staging'
      },
      {
        kind: 'agent_turn_started',
        conversation: 'dm_owner',
        turnId: 500
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_turn_end',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Inspect staging pod',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'agent_turn_ended',
        conversation: 'dm_owner',
        turnId: 500,
        stopReason: 'cancellation',
        stateOnly: true
      }
    ],
    expect: [{ kind: 'prompt_card', promptId: 'p_turn_end', postedCount: 1, closed: true }]
  },
  {
    id: 'prompts.stale-tap-refused-and-closed',
    group: 'prompts',
    title: 'stale button tap is refused and closes the prompt card',
    needs: ['buttons', 'edit'],
    fallback: 'prompts.typed-code-fallback',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Rotate test key'
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_stale',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Rotate key',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'agent_refuse_prompt_answer',
        promptId: 'p_stale',
        reason: 'prompt_not_pending'
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_stale',
        optionId: 'allow'
      }
    ],
    expect: [
      { kind: 'seam_prompt_not_answered', promptId: 'p_stale' },
      { kind: 'prompt_card', promptId: 'p_stale', postedCount: 1, closed: true }
    ]
  }
]
