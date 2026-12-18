import type { AcpOpenModelListContext } from '../acp/launch/acp-empty-model-list'
import {
  latestAntigravityLogSectionLines,
  readAntigravityAcpLogText,
  sanitizeAntigravityNetworkCause
} from './antigravity-oauth-network-error'

// agy lists models through Google Cloud Code Assist after it boots. A network failure there leaves
// `session/new` with an empty model list; only that evidence lets the host retry with a fresh agy.
const MODEL_LIST_FAILURE_LINE =
  /(?:failed to resolve user tier from LoadCodeAssist|failed to get the user tier|failed to get user'?s project|failed to get model infos|Failed to make code assist backend request(?:\s*\([^)]*\))?|failed to (?:fetch|load|list) (?:available )?models|timed out waiting for available models)\s*:?\s*(.*)$/i
const MODEL_LIST_SKIPPED = /skipping fetchAvailableModels and returning empty response/i
const MODEL_LIST_ADVERTISED = /Advertising available models to client:.*\bcount=[1-9]\d*\b/
const PERMANENT_MODEL_LIST_CAUSE =
  /\b(?:PERMISSION_DENIED|UNAUTHENTICATED|VALIDATION_REQUIRED|invalid_grant|API_KEY_[A-Z_]+|RESOURCE_EXHAUSTED|QUOTA_EXCEEDED)\b|quota exceeded|not signed in/i
const TRANSIENT_MODEL_LIST_CAUSE =
  /\bEOF\b|connection reset(?: by peer)?|connection refused|broken pipe|i\/o timeout|Client\.Timeout|context deadline exceeded|DeadlineExceeded|no such host|server misbehaving|temporary failure in name resolution|TLS handshake timeout|network is unreachable|proxyconnect|stream error|GOAWAY|http2: client connection lost|\bUNAVAILABLE\b|\bDEADLINE_EXCEEDED\b|timed out waiting for available models/i

type ModelListFailure = { detail: string; transient: boolean }

function transientModelListFailure(line: string, cause: string): boolean {
  return (
    !PERMANENT_MODEL_LIST_CAUSE.test(line) &&
    TRANSIENT_MODEL_LIST_CAUSE.test(cause || line) &&
    !MODEL_LIST_SKIPPED.test(line)
  )
}

/** Reads the latest agy boot section for an unresolved model-listing failure with a network cause. */
export function parseAntigravityModelListNetworkErrorFromLog(
  text: string
): { detail: string } | null {
  let matched: ModelListFailure | null = null
  for (const line of latestAntigravityLogSectionLines(text)) {
    if (MODEL_LIST_ADVERTISED.test(line)) {
      matched = null
      continue
    }
    if (MODEL_LIST_SKIPPED.test(line)) {
      matched = { detail: '', transient: false }
      continue
    }
    const failure = MODEL_LIST_FAILURE_LINE.exec(line)
    if (!failure) {
      continue
    }
    const cause = failure[1]!.trim()
    const transient = transientModelListFailure(line, cause)
    matched = {
      detail: transient ? sanitizeAntigravityNetworkCause(cause) : cause,
      transient
    }
  }
  return matched?.transient ? { detail: matched.detail } : null
}

/** Checks the launched `agy acp` server log for a transient model-listing network failure. */
export async function readAntigravityModelListNetworkError(input: {
  args: readonly string[]
  cwd: string
  env: Readonly<Record<string, string | undefined>>
  pid?: number
  launchedAtMs?: number
  platform?: NodeJS.Platform
}): Promise<{ detail: string } | null> {
  const text = await readAntigravityAcpLogText(input, { requireLaunchProcess: true })
  return text ? parseAntigravityModelListNetworkErrorFromLog(text) : null
}

/** `transient` only when this launch's own log proves the empty list came from a network failure. */
export async function classifyAntigravityEmptyModelList(
  context: AcpOpenModelListContext
): Promise<'transient' | null> {
  if (context.signal?.aborted) {
    return null
  }
  const found = await readAntigravityModelListNetworkError(context).catch(() => null)
  return found && !context.signal?.aborted ? 'transient' : null
}
