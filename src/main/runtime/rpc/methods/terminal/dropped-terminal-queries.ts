import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import { terminalStreamByteLength } from '../../terminal/terminal-stream-byte-length'
import type { TerminalOutputChunk } from './terminal-stream-types'

export type HeldOutput = TerminalOutputChunk & { replayedQueries?: true }

/** Snapshots omit control sequences; replay dropped queries so a waiting TUI still gets its reply. */
export class DroppedTerminalQueries {
  private queries = ''
  private overflowed = false
  private scanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE

  constructor(private readonly maxChars: number) {}

  /** The start of a sequence that the scanned output did not finish; scanning stops over the limit. */
  get unfinished(): string {
    return this.scanState.pending
  }

  collect(chunks: HeldOutput[]): void {
    for (const chunk of chunks) {
      if (this.overflowed) {
        return
      }
      if (chunk.replayedQueries) {
        // An unsent replay is always first. Preserve its order and budget across overlapping snapshots.
        this.queries = chunk.data
        continue
      }
      const seq = chunk.meta?.seq
      if (typeof seq !== 'number' || chunk.meta?.rawLength !== chunk.data.length) {
        this.scanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
        continue
      }
      const scan = scanTerminalReplyQuerySequences(
        chunk.data,
        seq - chunk.data.length,
        this.scanState,
        { ascii: chunk.data.length === chunk.bytes }
      )
      this.scanState = scan.state
      for (const query of scan.queries) {
        if (this.queries.length + query.data.length > this.maxChars) {
          this.overflowed = true
          break
        }
        this.queries += query.data
      }
    }
  }

  /** The dropped queries as one output to send before all held output, if any; then starts over. */
  takeReplay(): HeldOutput | undefined {
    const data = this.queries
    this.queries = ''
    this.overflowed = false
    this.scanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    return data ? { data, bytes: terminalStreamByteLength(data), replayedQueries: true } : undefined
  }
}
