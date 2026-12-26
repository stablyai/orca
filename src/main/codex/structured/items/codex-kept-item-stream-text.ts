import type { createAgentSessionDeltaCoalescer } from '../../../native-chat/agent-session-wire/publication/subscribers/agent-session-delta-coalescer'
import type { AgentJournalBoundedPayload } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { MAX_CODEX_ITEM_STREAM_STATES } from './codex-structured-item-stream-bounds'
import type { CodexItemStreamDeps } from './codex-structured-item-stream-contracts'

type Coalescer = Pick<
  ReturnType<typeof createAgentSessionDeltaCoalescer>,
  'snapshot' | 'append' | 'someLength'
>

/** Text past its last checkpoint is saved before a hand-off's last ack and on the daemon's ask. */
export function bindCodexCheckpointLiveText(
  sink: CodexItemStreamDeps['sink'],
  coalescer: Coalescer,
  checkpointLengths: ReadonlyMap<string, number>,
  flush: () => unknown
): (() => void) | undefined {
  return sink.bindLiveText?.({
    read: () => [],
    has: () => coalescer.someLength((key, length) => length !== (checkpointLengths.get(key) ?? 0)),
    flush: () => void flush(),
    deferrable: true
  })
}

/** Command rows that streamed output must leave as they are. */
export class CodexClosedStreamRows {
  /** Kept commands whose saved row is a truncated preview: it stays until their own end. */
  private readonly held = new Map<string, AgentJournalBoundedPayload>()
  /** Commands that ended without a report; bounded, as late output soon stops. */
  private readonly ended = new Set<string>()

  has = (key: string): boolean => this.held.has(key) || this.ended.has(key)

  heldOutput = (key: string): AgentJournalBoundedPayload | undefined => this.held.get(key)

  end(key: string): void {
    this.ended.add(key)
    if (this.ended.size > MAX_CODEX_ITEM_STREAM_STATES) {
      this.ended.delete(this.ended.values().next().value ?? '')
    }
  }

  /**
   * A kept command's stream resumes from the text its row already holds (not a change to save); a
   * truncated row is held whole until the command's own end.
   */
  seed(
    key: string,
    output: AgentJournalBoundedPayload,
    known: boolean,
    coalescer: Coalescer,
    checkpointLengths: Map<string, number>
  ): void {
    if (output.truncated) {
      this.held.set(key, output)
    } else if (known && !coalescer.snapshot(key) && coalescer.append(key, output.head)) {
      checkpointLengths.set(key, output.head.length)
    }
  }

  forget(key: string): void {
    this.held.delete(key)
    this.ended.delete(key)
  }

  clear(): void {
    this.held.clear()
    this.ended.clear()
  }
}
