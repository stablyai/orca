import { open, realpath, type FileHandle } from 'node:fs/promises'
import {
  BACKGROUND_TASK_OUTPUT_TAIL_BYTES,
  isBackgroundTaskOutputPath,
  type AgentSessionBackgroundTaskOutput
} from '#shared/agent-session/background-tasks/background-task-output-file'
import { REGULAR_FILE_OPEN_FLAGS } from '#shared/agent-hook-listener/reverse-file-region-scan'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'

const MISSING: AgentSessionBackgroundTaskOutput = { status: 'missing' }

/** A progress bar redraws its line after a carriage return; only the last drawing shows. */
function lastDrawing(line: string): string {
  let end = line.length
  while (end > 0 && line[end - 1] === '\r') {
    end--
  }
  return line.slice(line.lastIndexOf('\r', end - 1) + 1)
}

/** The end of one background task's log, and never any other file: the name is checked before and
 *  after links resolve, and the final component is opened without following a link. */
export async function readBackgroundTaskOutput(
  path: string,
  taskId: string,
  knownRevision?: string
): Promise<AgentSessionBackgroundTaskOutput> {
  if (!isBackgroundTaskOutputPath(path, taskId)) {
    return MISSING
  }
  let handle: FileHandle
  try {
    const real = await realpath(path)
    if (!isBackgroundTaskOutputPath(real, taskId)) {
      return MISSING
    }
    handle = await open(real, REGULAR_FILE_OPEN_FLAGS)
  } catch {
    return MISSING
  }
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) {
      return MISSING
    }
    const revision = `${stats.size}:${stats.mtimeMs}`
    if (revision === knownRevision) {
      return { status: 'unchanged' }
    }
    const length = Math.min(stats.size, BACKGROUND_TASK_OUTPUT_TAIL_BYTES)
    const start = stats.size - length
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, start)
    let text = buffer.subarray(0, bytesRead).toString('utf8')
    const truncated = start > 0
    if (truncated) {
      // A cut start can split a line or a character; begin at the next whole line, if one follows.
      const lineEnd = text.indexOf('\n')
      text =
        lineEnd !== -1 && lineEnd < text.length - 1
          ? text.slice(lineEnd + 1)
          : text.replace(/^\uFFFD+/, '')
    }
    const drawn = stripAnsiEscapeSequences(text).split('\n').map(lastDrawing).join('\n')
    return { status: 'read', revision, text: drawn, truncated }
  } catch {
    return MISSING
  } finally {
    await handle.close().catch(() => {})
  }
}
