import { HOST_COPY } from '#shared/host-copy/host-copy'
import type { GitLabJobTraceResult } from '#shared/gitlab/gitlab-types'
import { remoteRpcResultExceedsContentBudget } from '#shared/remote-runtime/rpc/remote-rpc-content-budget'

const MEASURED_CHUNK_CHARS = 64 * 1024

/** The end of a job log. Drops the line cut in half, unless that line is all the tail holds. */
export function jobLogTailResult(tail: string): GitLabJobTraceResult & { ok: true } {
  // A progress bar redraws one line with bare CRs, so a CR ends the cut piece too.
  const lineBreak = /\r\n?|\n/.exec(tail)
  const wholeLines = lineBreak ? tail.slice(lineBreak.index + lineBreak[0].length) : ''
  return {
    ok: true,
    trace: `${HOST_COPY.gitLabJobTraceHeadOmitted}\n${wholeLines || tail}`,
    traceHeadCode: 'gitLabJobTraceHeadOmitted'
  }
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

/** Keeps the end of a log too large for one remote reply. Local callers leave `maxBytes` undefined. */
export function limitJobLogToContentBudget(
  result: GitLabJobTraceResult,
  maxBytes: number | undefined
): GitLabJobTraceResult {
  if (
    maxBytes === undefined ||
    !result.ok ||
    !remoteRpcResultExceedsContentBudget(result, maxBytes, ['trace'])
  ) {
    return result
  }
  const { trace } = result
  let room = maxBytes - jsonBytes(jobLogTailResult(''))
  let start = trace.length
  while (start > 0) {
    const chunkStart = Math.max(0, start - MEASURED_CHUNK_CHARS)
    room -= jsonBytes(trace.slice(chunkStart, start))
    if (room < 0) {
      break
    }
    start = chunkStart
  }
  // The cut can split a character; its second half alone is unreadable.
  return jobLogTailResult(trace.slice(start).replace(/^[\uDC00-\uDFFF]/, ''))
}
