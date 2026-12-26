import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { AssistantMessageRetries } from './assistant-message-retries'
import type { ClaudeHelperKills } from './claude-helper-kills'
import type { HookTranscriptPolls } from './hook-transcript-polls'
import type { InterruptInference } from './interrupt-inference'
import type { StopReplyReads } from './stop-reply-reads'

type Row = EnrichedAgentHookEventPayload | undefined

/** The reads still pending behind each pane's row: a reply not yet written, a transcript being
 *  followed. The row's next hook, move or end decides them together. */
export class PendingHookReads {
  constructor(
    private readonly parts: {
      assistantMessageRetries: Pick<AssistantMessageRetries, 'clear' | 'clearAll'>
      stopReplyReads: Pick<StopReplyReads, 'end' | 'endAll'>
      transcriptPolls: Pick<HookTranscriptPolls, 'clear' | 'clearAll' | 'movePane'>
      helperKills: Pick<ClaudeHelperKills, 'clear' | 'clearAll' | 'move'>
      interrupts: Pick<
        InterruptInference,
        'cancelClaudeDismissal' | 'clearClaudeEvidence' | 'moveClaudeDismissal'
      >
    }
  ) {}

  /** Whatever cancels a pending reply retry also ends the pane's pending reads. */
  cancelReply(paneKey: string): void {
    this.parts.assistantMessageRetries.clear(paneKey)
    this.parts.stopReplyReads.end(paneKey)
  }

  cancelTranscriptWork(paneKey: string): void {
    this.parts.transcriptPolls.clear(paneKey)
    this.parts.helperKills.clear(paneKey)
    this.parts.interrupts.cancelClaudeDismissal(paneKey)
  }

  cancel(paneKey: string): void {
    this.cancelReply(paneKey)
    this.cancelTranscriptWork(paneKey)
  }

  /** The transcript work follows the pane to its new key; a pending reply ends with the old one. */
  move(from: string, toPaneKey: string, before: Row, after: Row): void {
    this.cancelReply(from)
    if (from !== toPaneKey) {
      this.parts.transcriptPolls.movePane(from, toPaneKey, before, after)
      this.parts.helperKills.move(from, toPaneKey, before, after)
      this.parts.interrupts.moveClaudeDismissal(from, toPaneKey)
    }
  }

  /** Server stop or status hooks off: every pending reply retry and read ends. */
  cancelAllReplies(): void {
    this.parts.assistantMessageRetries.clearAll()
    this.parts.stopReplyReads.endAll()
  }

  cancelAllTranscriptWork(): void {
    this.parts.transcriptPolls.clearAll()
    this.parts.helperKills.clearAll()
    this.parts.interrupts.clearClaudeEvidence()
  }
}
