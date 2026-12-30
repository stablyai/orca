import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '#shared/agent-hook-listener/normalization/normalize-hook-payload'
import { codexReplayLeftTranscriptWork } from '#shared/agent-hook-listener/providers/codex/codex-state'
import {
  type CodexTranscriptPollReads,
  pollCodexTranscriptStatus,
  readCodexTranscriptPoll
} from '#shared/agent-hook-listener/providers/codex/codex-transcript-poll'
import {
  hookTranscriptWatchPath,
  museHookPollPane,
  museLogOffset,
  nextMusePollDelay,
  shouldPollHookTranscript,
  transcriptPollUpdate
} from '#shared/agent-hook-listener/transcript-poll-policy'
import { AgentTranscriptPollScheduler } from '#shared/agent-hook-listener/transcripts/agent-transcript-poll-scheduler'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type { IncomingAgentHookEvent } from '../ingest/incoming-hook-event'
import type { LocalHookAdmission } from '../ingest/local-hook-admission'
import { retainTmuxHookWriterTopology } from '../rows/cli-writer-observation'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'

export const CODEX_SUBAGENT_POLL_MS = 1_000

type TranscriptPoll = {
  source: AgentHookSource
  body: unknown
  original: EnrichedAgentHookEventPayload
  delayMs?: number
}

/** Follows Codex and Muse work that sends no hook, by re-reading the transcript behind each row. */
export class HookTranscriptPolls {
  private readonly scheduler = new AgentTranscriptPollScheduler<TranscriptPoll>(
    CODEX_SUBAGENT_POLL_MS,
    (_key, poll, owner) => this.run(owner, poll)
  )

  private readonly replays = new Map<string, Pick<TranscriptPoll, 'body' | 'original'>>()

  constructor(
    private readonly state: HookListenerState,
    private readonly host: {
      serverOpen: () => boolean
      statusHooksEnabled: () => boolean
      env: () => string
      localHooks: Pick<LocalHookAdmission, 'accepts'>
      apply: (event: IncomingAgentHookEvent) => EnrichedAgentHookEventPayload | undefined
    }
  ) {}

  clear(paneKey: string): void {
    this.scheduler.clear(paneKey)
  }

  clearAll(): void {
    this.replays.clear()
    this.scheduler.clearAll()
  }

  dropReplays(): void {
    this.replays.clear()
  }

  movePane(
    from: string,
    toPaneKey: string,
    previousStatus: EnrichedAgentHookEventPayload | undefined,
    transferredStatus: EnrichedAgentHookEventPayload | undefined
  ): void {
    if (previousStatus && transferredStatus) {
      this.replaceRow(previousStatus, transferredStatus)
    }
    this.scheduler.move(from, toPaneKey)
    const replay = this.replays.get(from)
    this.replays.delete(from)
    this.replays.delete(toPaneKey)
    if (replay && replay.original === transferredStatus) {
      this.replays.set(toPaneKey, replay)
    }
  }

  replaceRow(previous: EnrichedAgentHookEventPayload, next: EnrichedAgentHookEventPayload): void {
    // Identity settlement replaces rows, including replayed ones still waiting for the server to bind.
    for (const poll of [
      this.scheduler.peek(previous.paneKey),
      this.replays.get(previous.paneKey)
    ]) {
      if (poll?.original === previous) {
        poll.original = next
        if (previous.paneKey !== next.paneKey && poll.body && typeof poll.body === 'object') {
          poll.body = { ...poll.body, paneKey: next.paneKey, tabId: next.tabId }
        }
      }
    }
  }

  /** Replay drains before the server binds, and a poll that runs then is dropped, so these wait for it to listen. */
  requestAfterReplay(body: unknown, original: EnrichedAgentHookEventPayload): void {
    if (!codexReplayLeftTranscriptWork(this.state, original.paneKey)) {
      return
    }
    if (this.host.serverOpen()) {
      this.schedule('codex', body, original)
    } else {
      this.replays.set(original.paneKey, { body, original })
    }
  }

  scheduleReplayed(): void {
    for (const { body, original } of this.replays.values()) {
      this.schedule('codex', body, original)
    }
    this.replays.clear()
  }

  schedule(
    source: AgentHookSource,
    body: unknown,
    original: EnrichedAgentHookEventPayload,
    delayMs?: number
  ): void {
    // Nested CLIs inherit pane keys; another provider must not clear this transcript poll.
    if (source !== 'codex' && source !== 'muse') {
      return
    }
    if (!shouldPollHookTranscript(this.state, source, original)) {
      this.scheduler.clear(original.paneKey)
      return
    }
    // Codex keeps the scheduler's cadence; a Muse poll without a delay is a fresh hook's 1s poll.
    const museDelayMs = source === 'muse' ? (delayMs ?? nextMusePollDelay()) : undefined
    this.scheduler.schedule(
      original.paneKey,
      { source, body, original, delayMs: museDelayMs },
      hookTranscriptWatchPath(this.state, source, original.paneKey),
      museDelayMs
    )
  }

  rearmIgnoredMuseHook(body: unknown): void {
    const paneKey = museHookPollPane(this.state, body, this.host.env())
    if (!paneKey) {
      return
    }
    const poll = this.scheduler.peek(paneKey)
    if (poll?.source === 'muse' && this.state.lastStatusByPaneKey.get(paneKey) === poll.original) {
      this.schedule('muse', poll.body, poll.original)
    }
  }

  private run(owner: { readonly key: string }, poll: TranscriptPoll): void | Promise<void> {
    const paneKey = owner.key
    if (!this.owns(paneKey, poll)) {
      return
    }
    if (poll.source !== 'codex') {
      this.apply(paneKey, poll, undefined)
      return
    }
    // Why: rollout reads stay off the main thread (#43539); the next tick waits for this one.
    return readCodexTranscriptPoll(this.state, paneKey).then((reads) => {
      // A hook that replaced the row mid-read owns the pane's poll now; its reads still apply.
      const current = this.scheduler.peek(owner.key)
      try {
        if (current?.source === 'codex' && this.owns(owner.key, current)) {
          this.apply(owner.key, current, reads)
        }
      } finally {
        reads.batch.release()
      }
    })
  }

  // Recheck ownership at callback time; newer events supersede this payload even if children remain.
  private owns(paneKey: string, { original, source, body }: TranscriptPoll): boolean {
    return (
      paneKey === original.paneKey &&
      this.host.serverOpen() &&
      this.host.statusHooksEnabled() &&
      this.host.localHooks.accepts(source, body, paneKey) &&
      this.state.lastStatusByPaneKey.get(original.paneKey) === original
    )
  }

  private apply(
    paneKey: string,
    poll: TranscriptPoll,
    codexReads: CodexTranscriptPollReads | undefined
  ): void {
    const { source, body, original } = poll
    const logOffset = source === 'muse' ? museLogOffset(this.state, paneKey) : undefined
    const agentTypeOverride =
      original.payload.agentType !== source ? original.payload.agentType : undefined
    const normalized = codexReads
      ? pollCodexTranscriptStatus(this.state, original, body, this.host.env(), codexReads)
      : normalizeHookPayload(
          this.state,
          source,
          body,
          this.host.env(),
          agentTypeOverride ? { agentTypeOverride } : undefined
        )
    if (!normalized) {
      return
    }
    // A poll's Stop is read from the hook body too, so a tmux host keeps its shared topology.
    retainTmuxHookWriterTopology(normalized, body)
    const update = transcriptPollUpdate(source, original, normalized)
    const next = update ? this.host.apply(update) : original
    if (next) {
      const quiet = !update && museLogOffset(this.state, paneKey) === logOffset
      const delayMs = source === 'muse' ? nextMusePollDelay(poll.delayMs, quiet) : undefined
      this.schedule(source, body, next, delayMs)
    }
  }
}
