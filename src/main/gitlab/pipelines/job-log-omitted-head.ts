import { HOST_COPY } from '#shared/host-copy/host-copy'
import type { GitLabJobTraceResult } from '#shared/gitlab/gitlab-types'
import { remoteRpcResultExceedsContentBudget } from '#shared/remote-runtime/rpc/remote-rpc-content-budget'

const MEASURED_CHUNK_CHARS = 64 * 1024

/** The end of a job log. Drops the line cut in half, unless that line is all the tail holds. */
export function jobLogTailResult(
  tail: string,
  startsOnLineBoundary = false
): GitLabJobTraceResult & { ok: true } {
  const firstLineBreak = startsOnLineBoundary ? -1 : tail.indexOf('\n')
  const wholeLines = firstLineBreak === -1 ? '' : tail.slice(firstLineBreak + 1)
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
  // Halving the step fills the room to the last character without measuring the whole log.
  for (let step = MEASURED_CHUNK_CHARS; step >= 1 && start > 0;) {
    let next = Math.max(0, start - step)
    if (next > 0 && /^[\uDC00-\uDFFF]/.test(trace.charAt(next))) {
      next -= 1
    }
    const bytes = jsonBytes(trace.slice(next, start)) - 2
    if (bytes > room) {
      step = Math.floor(step / 2)
      continue
    }
    room -= bytes
    start = next
  }
  return jobLogTailResult(trace.slice(start), trace[start - 1] === '\n')
}
