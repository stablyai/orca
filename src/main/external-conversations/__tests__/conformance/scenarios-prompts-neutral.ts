// Adapter-neutral prompt lifecycle scenarios (no button/edit need; run on all connectors including iMessage).
import type { ConformanceScenario } from './contract'

const APPROVAL_OPTIONS = [
  { id: 'allow', label: 'Allow' },
  { id: 'deny', label: 'Deny' }
] as const

export const PROMPT_NEUTRAL_SCENARIOS: readonly ConformanceScenario[] = [
  {
    id: 'prompts.owner-answers-prompt',
    group: 'prompts',
    title: 'owner answering an open prompt delivers the chosen option to the seam',
    steps: [
      {
        kind: 'inbound_message',
        id: 'm1',
        actor: 'owner',
        place: { kind: 'dm', actor: 'owner' },
        text: 'Run schema check'
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_ctrl',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Inspect schema diff',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_ctrl',
        optionId: 'allow'
      }
    ],
    expect: [{ kind: 'seam_prompt_answered', promptId: 'p_ctrl', optionId: 'allow', count: 1 }]
  },
  {
    id: 'prompts.answered-in-orca-rejects-chat-reply',
    group: 'prompts',
    title: 'a prompt answered in Orca cannot be answered again from chat',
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
        promptId: 'p_orca_neutral',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Apply migration 042',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'agent_prompt_answered_in_orca',
        conversation: 'dm_owner',
        promptId: 'p_orca_neutral',
        answeredWith: 'Allow'
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_orca_neutral',
        optionId: 'allow'
      }
    ],
    expect: [{ kind: 'seam_prompt_not_answered', promptId: 'p_orca_neutral' }]
  },
  {
    id: 'prompts.replaced-rejects-old-reply',
    group: 'prompts',
    title: 'a superseded prompt cannot be answered from chat while the newer prompt can',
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
        promptId: 'p_old_neutral',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Step one approval',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'agent_prompt',
        conversation: 'dm_owner',
        promptId: 'p_new_neutral',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Step two approval',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_old_neutral',
        optionId: 'allow'
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_new_neutral',
        optionId: 'deny'
      }
    ],
    expect: [
      { kind: 'seam_prompt_not_answered', promptId: 'p_old_neutral' },
      { kind: 'seam_prompt_answered', promptId: 'p_new_neutral', optionId: 'deny', count: 1 }
    ]
  },
  {
    id: 'prompts.turn-end-rejects-chat-reply',
    group: 'prompts',
    title: 'an open prompt cannot be answered from chat after its turn ends',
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
        promptId: 'p_end_neutral',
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
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_end_neutral',
        optionId: 'allow'
      }
    ],
    expect: [{ kind: 'seam_prompt_not_answered', promptId: 'p_end_neutral' }]
  },
  {
    id: 'prompts.stale-answer-drops-prompt',
    group: 'prompts',
    title: 'a prompt refused as not pending is dropped so a retry does not deliver an answer',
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
        promptId: 'p_stale_neutral',
        promptKind: 'approval',
        tool: 'Bash',
        summary: 'Rotate key',
        options: APPROVAL_OPTIONS
      },
      {
        kind: 'agent_refuse_prompt_answer',
        promptId: 'p_stale_neutral',
        reason: 'prompt_not_pending',
        once: true
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_stale_neutral',
        optionId: 'allow'
      },
      {
        kind: 'inbound_prompt_action',
        actor: 'owner',
        promptId: 'p_stale_neutral',
        optionId: 'allow'
      }
    ],
    expect: [{ kind: 'seam_prompt_not_answered', promptId: 'p_stale_neutral' }]
  }
]
