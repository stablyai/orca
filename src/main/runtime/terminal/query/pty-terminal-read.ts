import type {
  RuntimeTerminalRead,
  RuntimeTerminalState
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import { readTerminalTail } from '../output/tail/terminal-tail-read'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

/** A terminal's kept output, read from its process record rather than a pane's. */
export function readPtyTerminal(
  handle: string,
  pty: RuntimePtyWorktreeRecord,
  opts: { cursor?: number; limit?: number } = {}
): RuntimeTerminalRead {
  const { endedOutput } = pty
  if (pty.connected || !endedOutput) {
    return readHeldPtyTail(handle, pty, opts)
  }
  return readTerminalTail({
    handle,
    status: ptyStatus(pty),
    previewLines: endedOutput.preview,
    completedLines: endedOutput.completed,
    partialLine: '',
    completedLineCount: endedOutput.linesTotal,
    bufferTruncated: endedOutput.truncated,
    oldestCompletedLineSliced: endedOutput.oldestCompletedLineSliced,
    clippedCompletedOffsets: endedOutput.clippedCompletedOffsets,
    cursor: opts.cursor,
    limit: opts.limit
  })
}

const ptyStatus = (pty: RuntimePtyWorktreeRecord): RuntimeTerminalState =>
  pty.connected ? 'running' : pty.lastExitCode !== null ? 'exited' : 'unknown'

/** The output the record itself holds, which its exit releases. */
export function readHeldPtyTail(
  handle: string,
  pty: RuntimePtyWorktreeRecord,
  opts: { cursor?: number; limit?: number }
): RuntimeTerminalRead {
  return readTerminalTail({
    handle,
    status: ptyStatus(pty),
    previewLines: pty.tailBuffer,
    completedLines: pty.tailTranscriptBuffer,
    partialLine: pty.tailPartialLine,
    completedLineCount: pty.tailLinesTotal,
    bufferTruncated: pty.tailTruncated,
    cursor: opts.cursor,
    limit: opts.limit
  })
}
