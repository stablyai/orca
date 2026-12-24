import type { Readable } from 'node:stream'
import { ownRetainedString } from '../../../../shared/text/own-retained-string'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'

type PluginWorkerOutputSink = (level: 'info' | 'warn' | 'error', line: string) => void

export const PLUGIN_WORKER_OUTPUT_LINE_LIMIT = 8192
const TRUNCATION_SUFFIX = '… [truncated]'

/** Keeps a worker's unterminated output bounded even if it never writes a newline. */
export function pipePluginWorkerOutput(
  stream: Readable | null,
  level: 'info' | 'error',
  log: PluginWorkerOutputSink
): void {
  if (!stream) {
    return
  }
  let buffered = ''
  let discarding = false

  function emit(line: string, truncated = false): void {
    if (line.trim().length > 0) {
      log(
        level,
        ownRetainedString(
          truncated
            ? `${sliceAtCodeUnitLimit(line, PLUGIN_WORKER_OUTPUT_LINE_LIMIT - TRUNCATION_SUFFIX.length)}${TRUNCATION_SUFFIX}`
            : line
        )
      )
    }
  }

  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    let remaining = chunk
    while (remaining.length > 0) {
      if (discarding) {
        const newline = remaining.indexOf('\n')
        if (newline === -1) {
          return
        }
        discarding = false
        remaining = remaining.slice(newline + 1)
        continue
      }
      const newline = remaining.indexOf('\n')
      const segment = newline === -1 ? remaining : remaining.slice(0, newline)
      const available = PLUGIN_WORKER_OUTPUT_LINE_LIMIT - buffered.length
      if (segment.length > available) {
        emit(buffered + sliceAtCodeUnitLimit(segment, available), true)
        buffered = ''
        discarding = newline === -1
      } else {
        buffered += newline === -1 ? ownRetainedString(segment) : segment
        if (newline !== -1) {
          emit(buffered)
          buffered = ''
        }
      }
      if (newline === -1) {
        return
      }
      remaining = remaining.slice(newline + 1)
    }
  })
  stream.on('end', () => {
    if (!discarding) {
      emit(buffered)
    }
    buffered = ''
  })
}
