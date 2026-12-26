import type { RuntimeTerminalRead } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { readTerminalTail } from '../output/tail/terminal-tail-read'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

/** A terminal's kept output, read from its process record rather than a pane's. */
export function readPtyTerminal(
  handle: string,
  pty: RuntimePtyWorktreeRecord,
  opts: { cursor?: number; limit?: number } = {}
): RuntimeTerminalRead {
  return readTerminalTail({
    handle,
    status: pty.connected ? 'running' : pty.lastExitCode !== null ? 'exited' : 'unknown',
    previewLines: pty.tailBuffer,
    completedLines: pty.tailTranscriptBuffer,
    partialLine: pty.tailPartialLine,
    completedLineCount: pty.tailLinesTotal,
    bufferTruncated: pty.tailTruncated,
    cursor: opts.cursor,
    limit: opts.limit
  })
}
