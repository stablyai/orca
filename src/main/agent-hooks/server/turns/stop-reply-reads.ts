import { stat } from 'node:fs/promises'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import {
  areAllAntigravityReadSlotsAbandoned,
  isAntigravityTranscriptPathStalled
} from '#shared/agent-hook-listener/providers/antigravity/antigravity-transcript-async-reads'
import { reportsOnlyClaudeModel } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-model-switch'
import { retainClaudeLeadModel } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import { claudeReplyModelChange } from '#shared/agent-hook-listener/providers/claude/transcripts/claude-transcript-reply-model'
import { droidVerdictFields } from '#shared/agent-hook-listener/providers/droid/droid-turn-outcome'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { normalizeAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import type { LocalHookAdmission } from '../ingest/local-hook-admission'
import type { NormalizedLocalHook } from '../ingest/normalized-local-hook'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import {
  replyModelRead,
  replyRead,
  type StopTranscriptFind,
  type StopTranscriptRead,
  verdictRead
} from './stop-transcript-reads'

/** One Stop's pending transcript reads. Each retries on its own timer and publishes its find at
 *  once; any later hook that changes the row ends them all. */
type StopReplyClaim = {
  readonly source: AgentHookSource
  readonly body: unknown
  readonly paneKey: string
  /** False once hooks were turned off or the server restarted. */
  readonly hooksCurrent: () => boolean
  /** The Stop's row as last published; each read adds to it only while the pane still holds it. */
  row: EnrichedAgentHookEventPayload
  pendingReads: number
  readonly timers: Set<ReturnType<typeof setTimeout>>
  /** A statusline report since the Stop is newer than the reply's model. */
  replyModelSuperseded?: boolean
}

/** A Stop that came without its reply gets it from the transcript, and a Droid Stop its turn
 *  verdict, read off the event loop. */
export class StopReplyReads {
  /** One per pane with a read in flight; any later hook that changes the row ends it. */
  private readonly claims = new Map<string, StopReplyClaim>()

  constructor(
    private readonly state: HookListenerState,
    private readonly host: {
      /** A check that answers false once hooks were turned off or the server restarted. */
      hooksFence: () => () => boolean
      localHooks: Pick<LocalHookAdmission, 'accepts'>
      restate: (row: AgentHookEventPayload) => EnrichedAgentHookEventPayload | undefined
    }
  ) {}

  end(paneKey: string): void {
    const claim = this.claims.get(paneKey)
    if (claim) {
      this.endClaim(claim)
    }
  }

  endAll(): void {
    for (const claim of this.claims.values()) {
      this.endClaim(claim)
    }
  }

  /** After every applied live hook: it ends the pane's pending reads, or starts them for its Stop. */
  follow(
    source: AgentHookSource,
    body: unknown,
    rowBefore: AgentHookEventPayload | undefined,
    enriched: EnrichedAgentHookEventPayload,
    { event, stopTranscriptPath, droidVerdictTranscriptPath }: NormalizedLocalHook
  ): void {
    // A refused hook leaves the row it lost to: it neither ends that row's reads nor starts any.
    if (enriched === rowBefore || (event && reportsOnlyClaudeModel(event))) {
      return
    }
    this.end(enriched.paneKey)
    // A child's held permission card is not the lead's Stop row; restating it would drop the card.
    if (enriched.toolAgentId !== undefined) {
      return
    }
    const reads: [string, StopTranscriptRead][] = []
    if (
      stopTranscriptPath &&
      !(
        enriched.payload.agentType === 'antigravity' &&
        (isAntigravityTranscriptPathStalled(stopTranscriptPath) ||
          areAllAntigravityReadSlotsAbandoned())
      )
    ) {
      const format = enriched.payload.agentType === 'copilot' ? 'copilot' : 'shared'
      reads.push([stopTranscriptPath, replyRead(stopTranscriptPath, format)])
    }
    if (droidVerdictTranscriptPath) {
      reads.push([droidVerdictTranscriptPath, verdictRead(droidVerdictTranscriptPath)])
    }
    // Claude hooks name the model only at SessionStart; each Stop's reply names the one /model set.
    const replyModelPath =
      enriched.payload.agentType === 'claude' && enriched.hookEventName === 'Stop'
        ? enriched.providerSession?.transcriptPath
        : undefined
    if (replyModelPath) {
      reads.push([replyModelPath, replyModelRead(replyModelPath)])
    }
    if (reads.length === 0) {
      return
    }
    const claim: StopReplyClaim = {
      source,
      body,
      paneKey: enriched.paneKey,
      hooksCurrent: this.host.hooksFence(),
      row: enriched,
      pendingReads: reads.length,
      timers: new Set()
    }
    this.claims.set(enriched.paneKey, claim)
    // A slow or stalled read never holds back the other's find.
    for (const [transcriptPath, read] of reads) {
      this.readTranscript(claim, transcriptPath, read)
    }
  }

  /** Claude's statusline names the live model, even an unchanged one, so it wins over a pending
   *  Stop read of the model that wrote the reply. */
  supersedeModel(paneKey: string): void {
    const claim = this.claims.get(paneKey)
    if (claim) {
      claim.replyModelSuperseded = true
    }
  }

  private endClaim(claim: StopReplyClaim): void {
    for (const timer of claim.timers) {
      clearTimeout(timer)
    }
    claim.timers.clear()
    if (this.claims.get(claim.paneKey) === claim) {
      this.claims.delete(claim.paneKey)
    }
  }

  /** The pane's row while it is still this claim's Stop. The claim ends with any later hook, even
   *  one in the same millisecond; the receipt check rejects rows Orca rebuilt meanwhile (a pane
   *  sleeping, an exited agent's resume row) while an identity settling keeps it. */
  private currentStopRow(claim: StopReplyClaim): AgentHookEventPayload | undefined {
    const row = this.state.lastStatusByPaneKey.get(claim.paneKey)
    const stop = claim.row
    return claim.hooksCurrent() &&
      this.claims.get(claim.paneKey) === claim &&
      this.host.localHooks.accepts(claim.source, claim.body, claim.paneKey) &&
      row &&
      !('paneSleep' in row && row.paneSleep) &&
      !('providerSessionOnly' in row && row.providerSessionOnly) &&
      'receivedAt' in row &&
      row.receivedAt === stop.receivedAt &&
      'stateStartedAt' in row &&
      row.stateStartedAt === stop.stateStartedAt &&
      row.payload.state === stop.payload.state &&
      row.payload.prompt === stop.payload.prompt
      ? row
      : undefined
  }

  /** The Stop already applied in hook order; one read off the event loop retries on its own budget
   *  until it finds what it reads, then adds that to the Stop's row. */
  private readTranscript(
    claim: StopReplyClaim,
    transcriptPath: string,
    read: StopTranscriptRead,
    attempt = 1,
    progress: { scannedSize?: number } = {}
  ): void {
    if (!this.currentStopRow(claim)) {
      this.endClaim(claim)
      return
    }
    const scan = async (): Promise<StopTranscriptFind | undefined> => {
      const size = await stat(transcriptPath).then(
        (stats) => stats.size,
        () => undefined
      )
      // A retry reads only lines reaching past its last scan's size, and nothing if the file hasn't grown.
      const previous = progress.scannedSize
      if (size !== undefined && size === previous) {
        return undefined
      }
      progress.scannedSize = size
      return read.scan(
        () => this.currentStopRow(claim) !== undefined,
        size !== undefined && previous !== undefined && size > previous ? previous : undefined,
        // A failed read saw nothing; the next retry reads in full even at the same size.
        () => {
          progress.scannedSize = undefined
        }
      )
    }
    void scan().then((found) => {
      const row = this.currentStopRow(claim)
      if (!row) {
        this.endClaim(claim)
        return
      }
      const delay = found ? undefined : read.retryDelayMs(attempt)
      if (delay !== undefined) {
        // Stop can precede the transcript flush.
        const timer = setTimeout(() => {
          claim.timers.delete(timer)
          this.readTranscript(claim, transcriptPath, read, attempt + 1, progress)
        }, delay)
        timer.unref?.()
        claim.timers.add(timer)
        return
      }
      if (found) {
        this.restateRow(claim, row, found)
      }
      claim.pendingReads -= 1
      if (claim.pendingReads === 0) {
        this.endClaim(claim)
      }
    })
  }

  private restateRow(
    claim: StopReplyClaim,
    row: AgentHookEventPayload,
    { text, verdict, model }: StopTranscriptFind
  ): void {
    const newModel =
      model && !claim.replyModelSuperseded
        ? claudeReplyModelChange(row.payload.model, model)
        : undefined
    if (!text && !verdict && !newModel) {
      return
    }
    const payload = normalizeAgentStatusPayload({
      ...row.payload,
      ...(newModel ? { model: newModel } : {}),
      ...(text ? { lastAssistantMessage: text, lastAssistantMessageIsToolOutput: undefined } : {}),
      ...(verdict ? droidVerdictFields(verdict, claim.row.stateStartedAt) : {})
    })
    if (!payload) {
      return
    }
    const tool = text ? this.state.lastToolByPaneKey.get(claim.paneKey) : undefined
    if (tool) {
      // Later rebuilds of this turn's row read the snapshot, not the row.
      this.state.lastToolByPaneKey.set(claim.paneKey, {
        ...tool,
        lastAssistantMessage: payload.lastAssistantMessage,
        lastAssistantMessageIsToolOutput: undefined
      })
    }
    // The restate is this Stop's own row change: it must not end the Stop's other read.
    this.claims.delete(claim.paneKey)
    const restated = this.host.restate({
      ...row,
      payload,
      // The whole reply answers the lead's turn; the row keeps only its capped preview.
      ...(text ? { replyCandidate: text } : {}),
      hookEventName: undefined,
      hasExplicitPrompt: undefined
    })
    if (restated && newModel) {
      // Later lead events rebuild the row from this record.
      retainClaudeLeadModel(this.state, claim.paneKey, newModel)
    }
    claim.row = restated ?? claim.row
    this.claims.set(claim.paneKey, claim)
  }
}
