import { isCursorAcpSessionRow } from '#shared/ai-vault/session-display/cursor-acp-session-path'
import { inSessionParseFileLane } from '../../ai-vault/parse-cache/session-parse-file-lane'
import { isTextTaskRequestSession } from '../../ai-vault/parsing/text-task-request-sessions'
import { requestWholeTranscriptRead } from '../../ai-vault/transcripts/session-transcript-reader'
import { traceSessionSearch } from '../session-search-trace'
import {
  isBuiltInAiVaultAgent,
  type BuiltInAiVaultAgent
} from '#shared/ai-vault/contracts/ai-vault-types'
import {
  registerTranscriptConsumer,
  type TranscriptConsumer,
  type TranscriptMessage,
  type TranscriptReadConsumer,
  type TranscriptReadOutcome,
  type TranscriptReadStart
} from '../../ai-vault/transcripts/session-transcript-consumers'
import type { SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import { isOpenCodeSnapshot, proveOpenCodeSnapshot } from './session-search-opencode-snapshot'
import { fileIdentity, type SessionSearchIndexedFile } from '../storage/session-search-file-cursor'
import type { SessionSearchFileWrite } from '../storage/session-search-index-writer'
import type {
  SessionSearchResumableCursor,
  SessionSearchIndexStore
} from '../storage/session-search-store-types'

export const SELF_CONTAINED_TRANSCRIPT_AGENTS = {
  claude: true,
  qoder: true,
  codebuddy: true,
  codex: false, // session_index.jsonl can override titles.
  gemini: true,
  copilot: true,
  cursor: false, // Sibling chat metadata enriches the transcript.
  antigravity: false, // Workspace history enriches the transcript separately.
  opencode: false, // SQLite or a separate message directory.
  opencode2: false,
  zcode: false,
  grok: false, // chat_history.jsonl supplies messages.
  hermes: false, // state.db supplies messages.
  rovo: false, // session_context.json supplies messages.
  openclaw: true,
  pi: true,
  omp: true,
  'prime-agent': true,
  droid: true,
  cline: false, // A .messages.json sidecar supplies messages.
  devin: false, // sessions.db supplies metadata.
  kimi: false, // agents/main/wire.jsonl supplies messages.
  muse: true,
  jcode: true,
  kiro: false, // A .jsonl sidecar supplies messages.
  dsh: false // Compressed frames cannot resume from a plain byte offset.
} satisfies Record<BuiltInAiVaultAgent, boolean>

/** Proven index gaps need whole reads; declined transfers leave committed coverage unchanged. */
export class SessionSearchIndexConsumer implements TranscriptConsumer {
  constructor(private readonly store: SessionSearchIndexStore) {}

  resumableCursor(candidate: SessionFileCandidate): SessionSearchResumableCursor | null {
    return this.store.resumableCursor(candidate)
  }

  beginRead(start: TranscriptReadStart): TranscriptReadConsumer | null {
    const { candidate } = start
    // A Cursor ACP session lists by its metadata alone; there is no conversation to index.
    if (
      this.store.acceptingReads === false ||
      isCursorAcpSessionRow({ agent: candidate.agent, filePath: candidate.file.path })
    ) {
      return null
    }
    // A fully covered self-contained transcript has nothing new to publish, even under another agent’s fold.
    if (
      isBuiltInAiVaultAgent(candidate.agent) &&
      SELF_CONTAINED_TRANSCRIPT_AGENTS[candidate.agent] &&
      (candidate.file.sidecar === undefined || candidate.file.sidecar === 'none') &&
      this.store.coversTranscript(candidate)
    ) {
      return null
    }
    const snapshot =
      start.mode === 'replace' && isOpenCodeSnapshot(candidate)
        ? this.store.indexedFile(candidate.file.path, fileIdentity(candidate.file))
        : undefined
    // Opportunistic history listings bypass the index pass's retry gate.
    if (snapshot?.heldOutAt === candidate.file.mtimeMs) {
      return null
    }
    if (start.mode === 'append') {
      const cursor = this.store.indexedFile(candidate.file.path, fileIdentity(candidate.file))
      if (!cursor || cursor.byteOffset !== start.previousByteOffset) {
        const recoverable = this.store.resumableCursor(candidate)
        if (recoverable && recoverable.byteOffset < start.previousByteOffset) {
          if (start.indexing) {
            // Why: invalidate after this lane saves its resume point, before the next read acquires it.
            void inSessionParseFileLane(candidate.file.path, async () =>
              requestWholeTranscriptRead(candidate.file.path)
            ).catch(() => undefined)
          }
          return null
        }
        // A missing span or partial cursor requires a whole read; appending would preserve an index hole.
        this.store.setFileState(candidate.file.path, 'due')
        return null
      }
    }
    // A restart dropped the parser's resume point; append past our cursor once the reread proves the prefix.
    const resume = start.mode === 'replace' ? this.provableCursor(start) : null
    const write = resume
      ? this.store.beginWrite(
          candidate,
          'append',
          resume.byteOffset,
          start.identity,
          start.indexing,
          start.signal
        )
      : this.store.beginWrite(
          candidate,
          start.mode,
          start.previousByteOffset,
          start.identity,
          start.indexing,
          start.signal
        )
    if (!write) {
      return null
    }
    return new SessionSearchReadConsumer(this.store, start, write, resume, snapshot)
  }

  private provableCursor(start: TranscriptReadStart): SessionSearchResumableCursor | null {
    if (!start.prefixOffsets) {
      return null
    }
    const cursor = this.store.resumableCursor(start.candidate)
    return cursor && start.prefixOffsets.has(cursor.byteOffset) ? cursor : null
  }
}

class SessionSearchReadConsumer implements TranscriptReadConsumer {
  private failed = false
  private prefixProven = false
  private snapshot?: ReturnType<typeof proveOpenCodeSnapshot>

  constructor(
    private readonly store: SessionSearchIndexStore,
    private readonly start: TranscriptReadStart,
    private write: SessionSearchFileWrite,
    private readonly resume: SessionSearchResumableCursor | null = null,
    private readonly cursor?: SessionSearchIndexedFile | null
  ) {}

  startSnapshot(messages: readonly TranscriptMessage[]): number {
    if (this.cursor === undefined || this.write.cancelled?.() || this.write.failed?.()) {
      return 0
    }
    const { candidate, identity, indexing, signal } = this.start
    const proof = proveOpenCodeSnapshot(candidate, messages, this.cursor)
    if (proof.offset !== null) {
      const append = this.store.beginWrite(
        candidate,
        'append',
        proof.offset,
        identity,
        indexing,
        signal
      )
      if (!append) {
        return 0
      }
      this.write.discard()
      this.write = append
    }
    this.snapshot = proof
    return proof.offset ?? 0
  }

  async drain(): Promise<void> {
    await this.write.drain?.()
  }

  prefixReached(offset: number, digest: string): void {
    if (this.resume?.byteOffset === offset) {
      this.prefixProven = digest === this.resume.prefixHash
    }
  }

  message(message: TranscriptMessage): void {
    // Until the prefix is proven, messages belong to rows this index already holds.
    if (this.failed || (this.resume && !this.prefixProven)) {
      return
    }
    try {
      this.write.add(message)
    } catch (error) {
      // Keep finish() reachable so failures are recorded; throwing would detach this consumer.
      this.failed = true
      this.write.discard()
      this.store.reportWriteFailure(error)
    }
  }

  finish(outcome: TranscriptReadOutcome): void {
    if (outcome.cancelled || this.write.cancelled?.() || this.write.failed?.()) {
      // Cancellation must not count toward the failure limit for a healthy file.
      this.write.discard()
      return
    }
    const { candidate } = this.start
    if (this.resume && !this.prefixProven && !outcome.incomplete) {
      // A rewritten or unreached prefix leaves stale rows; the next pass replaces them.
      this.write.discard()
      traceSessionSearch('commit', () => this.store.setFileState(candidate.file.path, 'due'), {
        append: 0,
        replace: 0,
        rescueRejections: 1,
        rescueRejection: 'prefix-mismatch-or-unreached'
      })
      return
    }
    let committed = false
    let cancelled = false
    try {
      // Incomplete streams cannot advance the index cursor.
      if (!this.failed && !outcome.incomplete) {
        const filtered = withoutTextTaskSession(outcome)
        const next = this.snapshot ? this.snapshot.outcome(filtered) : filtered
        if (!next) {
          return
        }
        // Even a replacement or a dropped session can race a title change at the same offset.
        const previousPrefixHash = this.cursor?.snapshotHash
        committed = this.write.commit(previousPrefixHash ? { ...next, previousPrefixHash } : next)
      }
    } catch (error) {
      this.store.reportWriteFailure(error)
    } finally {
      // Sample cancellation before discard(), since worker stores mark discarded writes cancelled.
      cancelled = !committed && this.write.cancelled?.() === true
      this.write.discard()
    }
    if (committed) {
      this.store.writeCommitted(candidate)
      return
    }
    // A fenced/removed/closing write must not resurrect a deleted file or mark a healthy row failed.
    if (cancelled) {
      return
    }
    // Stamp and count repeated read failures so unchanged unreadable files can be held out.
    this.store.setFileState(candidate.file.path, 'failed', candidate.file.mtimeMs)
  }
}

/** One-shot text task runs stay out of search as they stay out of the list; a rejected session drops its rows. */
function withoutTextTaskSession(outcome: TranscriptReadOutcome): TranscriptReadOutcome {
  return outcome.session && isTextTaskRequestSession(outcome.session)
    ? { ...outcome, session: null }
    : outcome
}

export function registerSessionSearchIndexConsumer(store: SessionSearchIndexStore): () => void {
  return registerTranscriptConsumer(new SessionSearchIndexConsumer(store))
}
