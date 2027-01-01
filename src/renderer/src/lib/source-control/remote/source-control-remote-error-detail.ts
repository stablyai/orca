import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import {
  PUSH_SUMMARY_ERROR_LINE_PREFIX,
  REMOTE_READ_FAILURE_CAUSE_PATTERN
} from '#shared/git/remotes/git-remote-error'

const REMOTE_OPERATION_DETAIL_MAX_LENGTH = 200
const MISSING_REF_REASON = "' from the remote, but no such ref was fetched."

// Cap toast details from unbounded git stderr; callers retain the rethrown full error for logs.
export function truncateDetail(detail: string): string {
  if (detail.length <= REMOTE_OPERATION_DETAIL_MAX_LENGTH) {
    return detail
  }
  // A long branch name comes before the reason, so shorten the name instead.
  const reason = detail.endsWith(MISSING_REF_REASON) ? MISSING_REF_REASON : ''
  const headLength = REMOTE_OPERATION_DETAIL_MAX_LENGTH - reason.length
  return `${sliceAtCodeUnitLimit(detail, headLength).trimEnd()}...${reason}`
}

// Why: main's normalized message can be Git's `error:` cause line; it ranks below fatal: and remote: lines in raw stderr.
// Callers pass a message already IPC-unwrapped and stripped of ANSI sequences and credentials.
export function extractPublishFailureDetail(message: string): string | null {
  let remoteDetail: string | null = null
  let errorDetail: string | null = null

  for (const rawLine of iterateRemoteErrorLines(message)) {
    const line = rawLine.trim()
    if (!line) {
      continue
    }
    if (line.startsWith('fatal:')) {
      return truncateDetail(line.slice('fatal:'.length).trim())
    }
    if (line.startsWith('remote:')) {
      remoteDetail ??= truncateDetail(line.slice('remote:'.length).trim())
      continue
    }
    if (line.startsWith('error:')) {
      if (!line.startsWith(PUSH_SUMMARY_ERROR_LINE_PREFIX)) {
        errorDetail ??= truncateDetail(line.slice('error:'.length).trim())
      }
      continue
    }
    // Why: the main process puts this ref status after the server's reason; it is the cause only alone.
    if (line.startsWith('[remote rejected]')) {
      return remoteDetail ?? errorDetail ?? truncateDetail(line)
    }
    // Why: ssh causes (publickey, host key) carry no prefix and precede Git's read-failure line.
    if (REMOTE_READ_FAILURE_CAUSE_PATTERN.test(line)) {
      return truncateDetail(line)
    }
  }

  return remoteDetail ?? errorDetail
}

function* iterateRemoteErrorLines(message: string): Generator<string> {
  let lineStart = 0

  for (let index = 0; index < message.length; index++) {
    const code = message.charCodeAt(index)
    if (code !== 10 && code !== 13) {
      continue
    }

    yield message.slice(lineStart, index)
    if (code === 13 && message.charCodeAt(index + 1) === 10) {
      index++
    }
    lineStart = index + 1
  }

  if (lineStart <= message.length) {
    yield message.slice(lineStart)
  }
}
