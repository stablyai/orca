// Pure, adapter-neutral conformance scenario schema, driver contract, and observation types.
// Intentionally free of desktop or Node imports so cloud harnesses can adopt these files verbatim.
import type { AdapterId, CapabilityNeed, ChatCapabilities } from './capabilities'

export type ActorId = 'owner' | 'member' | 'stranger' | 'other_bot'

export type PlaceRef = { kind: 'dm'; actor: ActorId } | { kind: 'group'; thread?: string }

export type ScenarioSetup = {
  paused?: boolean
  members?: readonly ActorId[]
}

export type PromptOptionSpec = { id: string; label: string }

export type ScenarioStep =
  | {
      kind: 'inbound_message'
      id?: string
      actor: ActorId
      place: PlaceRef
      text: string
      mentionBot?: boolean
      mentionOtherBot?: boolean
      attachment?: {
        kind: 'image' | 'file'
        name: string
        sizeBytes: number
        slow?: boolean
      }
      bindThread?: string
    }
  | { kind: 'release_download'; messageId: string; expectFastText?: string }
  | { kind: 'advance_clock'; ms: number }
  | { kind: 'set_bot_paused'; paused: boolean }
  | { kind: 'agent_turn_started'; conversation: string; turnId: number }
  | { kind: 'agent_activity'; conversation: string; text: string }
  | {
      kind: 'agent_prompt'
      conversation: string
      promptId: string
      promptKind: 'approval' | 'question'
      tool?: string
      summary: string
      options: readonly PromptOptionSpec[]
      raisedBy?: 'conversation' | 'orca'
    }
  | {
      kind: 'agent_prompt_answered_in_orca'
      conversation: string
      promptId: string
      answeredWith: string
    }
  | {
      kind: 'agent_refuse_prompt_answer'
      promptId: string
      reason: 'prompt_not_pending'
      once?: boolean
    }
  | {
      kind: 'inbound_prompt_action'
      actor: ActorId
      promptId: string
      optionId: string
    }
  | {
      kind: 'inbound_typed_prompt_reply'
      actor: ActorId
      promptId: string
      optionIndex: number
    }
  | {
      kind: 'inbound_stop_action'
      actor: ActorId
      statusIndex?: number
    }
  | {
      kind: 'agent_bot_reply'
      conversation: string
      replyId: string
      text: string
      turnId: number
    }
  | {
      kind: 'agent_bot_reply_files'
      conversation: string
      replyId: string
      text?: string
      files: readonly { kind: 'image' | 'file'; name: string; content: string }[]
      turnId: number
    }
  | {
      kind: 'agent_fill_answer'
      conversation: string
      deliveryId?: string
      outcome?: 'answered' | 'failed' | 'no_answer'
      prose?: string
      failure?: {
        category: 'usage_limit' | 'signed_out' | 'folder_missing'
        agentName?: string
        timeZone?: string
        resetsAt?: number
      }
      failJournalSentOnce?: boolean
    }
  | {
      kind: 'agent_enqueue_report_offline'
      conversation: string
      replyId: string
      text: string
      turnId: number
    }
  | {
      kind: 'post_to_owner'
      postId: string
      text: string
    }
  | {
      kind: 'agent_turn_ended'
      conversation: string
      turnId: number | null
      stopReason?: 'success' | 'cancellation' | 'failure'
      origin?: 'delivery' | 'local'
      lastAssistantMessage?: string
      stateOnly?: boolean
      failJournalEnqueueOnce?: boolean
    }
  | { kind: 'restart_adapter'; sendSnapshot?: boolean }
  | { kind: 'stop_adapter' }
  | { kind: 'start_adapter' }
  | { kind: 'simulate_conflict' }

export type NoticeKind = 'not_allowed' | 'bot_paused' | 'oversized_file' | 'command_reply'

export type ScenarioExpectation =
  | { kind: 'seam_message_count'; count: number }
  | {
      kind: 'seam_received'
      textIncludes: string
      role?: 'owner' | 'member'
      exactText?: boolean
      hasImage?: boolean
      teammateContextIncludes?: string
      sameConversationAs?: number
      inTurn?: boolean
    }
  | {
      kind: 'seam_received_before_download_released'
      textIncludes: string
      downloadMessageId: string
    }
  | {
      kind: 'seam_cancelled'
      minCount?: number
      exactCount?: number
      requireTurnId?: number
    }
  | { kind: 'seam_prompt_answered'; promptId: string; optionId: string; count?: number }
  | { kind: 'seam_prompt_not_answered'; promptId: string }
  | { kind: 'outbound_answer_count'; count: number; contains?: string }
  | { kind: 'outbound_files'; count: number; kinds?: readonly ('image' | 'file')[] }
  | { kind: 'outbound_answers_in_order'; texts: readonly string[] }
  | { kind: 'outbound_long_answer_complete'; endMarker: string }
  | { kind: 'outbound_notice'; noticeKind: NoticeKind; count?: number; contains?: string }
  | { kind: 'ack_reaction'; state: 'added' | 'added_and_removed' }
  | { kind: 'status_lifecycle'; appeared: true; updatedWith?: string; cleared: true }
  | { kind: 'no_orphan_status_after_restart' }
  | { kind: 'prompt_card'; promptId: string; postedCount: number; closed?: boolean }
  | { kind: 'prompt_action_refused'; promptId: string }
  | { kind: 'prompt_typed_code_offered'; promptId: string }
  | { kind: 'health_state'; state: 'connected' | 'conflict' }

export type ConformanceScenario = {
  id: string
  group: 'admission' | 'turn-ui' | 'prompts' | 'delivery' | 'commands' | 'files' | 'health'
  title: string
  needs?: readonly CapabilityNeed[]
  /** Required when any adapter skips this scenario by capability: must pass on that adapter. */
  fallback?: string
  setup?: ScenarioSetup
  steps: readonly ScenarioStep[]
  expect: readonly ScenarioExpectation[]
}

export type KnownGap = {
  adapter: AdapterId
  scenario: string
  issue: string
  summary: string
}

export type RecordedSeamMessage = {
  externalId: string
  deliveryId: string
  text: string
  role?: string
  images: readonly string[]
  teammateContext: readonly string[]
  inTurn: boolean
}

export type RecordedSeamAnswer = {
  externalId: string
  promptId: string
  optionId: string
}

export type RecordedSeamCancel = {
  externalId: string
  deliveryId: string
  turnId?: number
}

export type ObservedPromptCard = {
  promptId: string
  postedCount: number
  closed: boolean
  refusedActionCount: number
}

export type ObservedNotice = {
  kind: NoticeKind
  text: string
}

export type ObservedStatus = {
  appeared: boolean
  updates: readonly string[]
  cleared: boolean
  orphansAfterRestart: number
}

export type AdapterObservation = {
  seamMessages: readonly RecordedSeamMessage[]
  seamAnswers: readonly RecordedSeamAnswer[]
  seamCancels: readonly RecordedSeamCancel[]
  outboundAnswers: readonly string[]
  outboundFiles: readonly { kind: 'image' | 'file' }[]
  /** True when the adapter delivered a long answer either via split text or attached reply file containing the full content. */
  longAnswerPayloads: readonly string[]
  notices: readonly ObservedNotice[]
  ackAddedCount: number
  ackRemovedCount: number
  status: ObservedStatus
  promptCards: ReadonlyMap<string, ObservedPromptCard>
  typedPromptCodes: ReadonlyMap<string, string>
  /** Maps slow download messageId -> texts observed on the seam before that download was released. */
  textsBeforeDownloadRelease: ReadonlyMap<string, readonly string[]>
  /** Maps slow download messageId -> whether the adapter actually started downloading it. */
  slowDownloadStarted: ReadonlyMap<string, boolean>
  health: 'connected' | 'conflict' | 'failed' | 'off'
}

export type ConformanceDriver = {
  readonly adapter: AdapterId
  readonly capabilities: ChatCapabilities
  runStep(step: ScenarioStep): Promise<void>
  observe(): Promise<AdapterObservation>
  cleanup(): Promise<void>
}

export type ConformanceDriverFactory = {
  readonly adapter: AdapterId
  readonly capabilities: ChatCapabilities
  create(setup?: ScenarioSetup): Promise<ConformanceDriver>
}
