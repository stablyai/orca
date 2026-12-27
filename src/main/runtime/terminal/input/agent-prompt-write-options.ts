import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import type { RuntimeTerminalWriteOptions } from './runtime-terminal-writer'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'

/** Agent-prompt writes add the correlation inputs a queued-acceptance receipt needs. */
export type RuntimeAgentPromptWriteOptions = Omit<
  RuntimeTerminalWriteOptions,
  'inputKind' | 'bypassPluginHooks'
> & {
  /** `launch` for the prompt an agent starts with; `driving` for any prompt sent to a running one. */
  inputKind: Exclude<TerminalInputKind, 'query-reply'>
  /** Caller observation may end without cancelling a paste already accepted by the host. */
  observationSignal?: AbortSignal
  /** Raw prompt text for submit scheduling; not written, only used for line-aware delays. */
  promptForSchedule?: string
  /** Caller observed composer input acceptance; schedule Enter using desktop draft-paste timing instead of render settlement. */
  composerReady?: boolean
  /** See buildAgentPromptPasteBytes. */
  leadLine?: string
  /** This prompt is a Dispatch's brief: a settled permission signal may release its Enter. */
  workerBrief?: true
  /** Return an accepted receipt as soon as input lands, instead of waiting for the turn. */
  acceptQueued?: boolean
  observationTimeoutMs?: number
  requestId?: string
  onInputAccepted?: (send: RuntimeTerminalSend) => void
  /** Wait through agent_prompt_blocked permissions until answer, exit, binding change or abort. */
  onPermission?: 'refuse' | 'wait'
  /** Refuse binding changes with terminal_handle_stale; never send admitted prompt text to a replacement process. */
  expectedBinding?: AgentPromptExpectedBinding
  /** Leave the paste unsent when a dialog shows after it, rather than answer the dialog with Enter. */
  withholdSubmitOnDialog?: boolean
  /** Refuse before the paste when the agent's composer holds text, which the prompt would join.
   *  `person-typed` lets text that Orca or the CLI left there pass. */
  refuseComposerDraft?: boolean | 'person-typed'
  assertContinuation?: () => void
  skipSubmitRetry?: boolean
  /** Run on accepted Enter write, including OMP paste framing; later abort cannot undo submitted text. */
  onSubmitWritten?: () => void
  /** Receives the held-prompt retry an OpenCode or OMP send, or a dsh brief, leaves running after it
   *  resolves; keep `beforeWrite` valid until the retry settles. */
  onHeldPromptRetry?: (retry: Promise<void>) => void
}

export type AgentPromptExpectedBinding = { ptyId: string; processIncarnation: string }

export type HeldAgentPrompt = {
  baseline: AgentPromptActivity
  readActivity: () => AgentPromptActivity
  /** Synchronous writability recheck run after the last await, immediately before retry Enter. */
  assertWritable?: () => void
  prompt: string | undefined
  inputStillCurrent?: () => boolean
  heldBudgetMs: number
  /** The retry runs on after its send, so it holds no receipt up. */
  outlivesSend?: true
}
