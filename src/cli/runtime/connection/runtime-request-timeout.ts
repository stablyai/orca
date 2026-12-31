import { ARTIFACT_CLI_REQUEST_TIMEOUT_MS } from '#shared/artifacts/artifacts'
import { AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS } from '#shared/agent-session/options/model-catalog/agent-model-catalog-request-timeout'
import {
  WORKTREE_CREATE_TIMEOUT_MS,
  WORKTREE_SET_TIMEOUT_MS
} from '#shared/worktree/creation/worktree-create-timeout'
import {
  isWorkerStartTimeoutWithinTimerLimit,
  ORCHESTRATION_READINESS_TIMEOUT_MS,
  resolveWorkerStartClientTimeoutMs,
  resolveWorkerStartReadinessTimeoutMs
} from '#shared/orchestration/orchestration-timing-budgets'
import { MAX_TIMER_DELAY_MS } from '#shared/concurrency/timer-delay'
import { FILE_DOWNLOAD_TIMEOUT_MS } from '#shared/tool-output-limits'
import { RuntimeClientError } from './types'

const LONG_POLL_CLIENT_GRACE_MS = 10_000
// The budget desktop and mobile give the same clone.
const PROJECT_CLONE_TIMEOUT_MS = 10 * 60_000
// Host budget is 45s for creation plus prompt readiness; give the reply transport generous slack.
const CUSTOM_CLI_AGENT_LAUNCH_REPLY_TIMEOUT_MS = 60_000
// The host looks the file up before the download's own budget starts.
const GOOGLE_DOWNLOAD_TIMEOUT_MS = FILE_DOWNLOAD_TIMEOUT_MS + 60_000
// Closing, creating and carrying into a new Home before its first message's delivery budget starts.
const BOT_CHAT_RESET_REPLACEMENT_ALLOWANCE_MS = 60_000
const BOT_CHAT_RESET_FIRST_MESSAGE_TIMEOUT_MS =
  ORCHESTRATION_READINESS_TIMEOUT_MS + BOT_CHAT_RESET_REPLACEMENT_ALLOWANCE_MS

/** Give server-side waits time to finish before the client transport times out. */
export function resolveRuntimeMethodTimeoutMs(
  method: string,
  params: unknown,
  requestTimeoutMs: number
): number {
  if (method === 'orchestration.workerStart') {
    const requestedValue = getTimeoutMsParam(params)
    const requested = typeof requestedValue === 'number' ? requestedValue : Number(requestedValue)
    if (!isWorkerStartTimeoutWithinTimerLimit(requested)) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--timeout-ms is too large for worker-start transport grace; the derived timeout must be <= ${MAX_TIMER_DELAY_MS}ms.`
      )
    }
    const readiness = resolveWorkerStartReadinessTimeoutMs(requested)
    return Math.max(resolveWorkerStartClientTimeoutMs(readiness), requestTimeoutMs)
  }
  if (method === 'orchestration.send') {
    return Math.max(resolveWorkerStartClientTimeoutMs(), requestTimeoutMs)
  }
  if ((method === 'orchestration.check' && isWaitingCheck(params)) || method === 'terminal.wait') {
    const inner = Number(getTimeoutMsParam(params))
    if (Number.isFinite(inner) && inner > 0) {
      return Math.max(inner + LONG_POLL_CLIENT_GRACE_MS, requestTimeoutMs)
    }
  }
  return Math.max(
    method === 'customCliAgent.launch' || method === 'customAcpAgent.launch'
      ? CUSTOM_CLI_AGENT_LAUNCH_REPLY_TIMEOUT_MS
      : 0,
    artifactMethodTimeoutMs(method),
    botUpdateTimeoutMs(method, params),
    botChatResetTimeoutMs(method, params),
    workspaceMutationTimeoutMs(method, params),
    requestTimeoutMs
  )
}

/** A longer reply limit once a remote host has the request; `timeoutMs` still bounds everything before. */
export function resolveRemoteReplyTimeoutMs(
  method: string,
  timeoutMs: number,
  explicit?: { timeoutMs?: number }
): number | undefined {
  const replyTimeoutMs = extendedReplyTimeoutMs(method)
  return replyTimeoutMs > 0 && explicit?.timeoutMs === undefined
    ? Math.max(replyTimeoutMs, timeoutMs)
    : undefined
}

/** This computer's reply limit; a local connection opens or fails at once, so it needs no other. */
export function resolveLocalReplyTimeoutMs(
  method: string,
  timeoutMs: number,
  explicit?: { timeoutMs?: number }
): number {
  return explicit?.timeoutMs ?? Math.max(extendedReplyTimeoutMs(method), timeoutMs)
}

function extendedReplyTimeoutMs(method: string): number {
  if (method === 'customCliAgent.launch' || method === 'customAcpAgent.launch') {
    return CUSTOM_CLI_AGENT_LAUNCH_REPLY_TIMEOUT_MS
  }
  if (method === 'projectHostSetup.clone') {
    return PROJECT_CLONE_TIMEOUT_MS
  }
  return method === 'google.gmail.attachment' || method === 'google.drive.download'
    ? GOOGLE_DOWNLOAD_TIMEOUT_MS
    : 0
}

export function isWaitingCheck(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    'wait' in params &&
    (params as { wait: unknown }).wait === true
  )
}

export function getTimeoutMsParam(params: unknown): unknown {
  if (typeof params !== 'object' || params === null || !('timeoutMs' in params)) {
    return undefined
  }
  return (params as { timeoutMs?: unknown }).timeoutMs
}

/** The desktop may wait once on an artifact API rate limit before replaying, so allow for it. */
export function artifactMethodTimeoutMs(method: string): number {
  return method.startsWith('artifacts.') ? ARTIFACT_CLI_REQUEST_TIMEOUT_MS : 0
}

/** Bots setup updates may probe cold remote/paired host model catalogs before saving. */
export function botUpdateTimeoutMs(method: string, params: unknown): number {
  const updates =
    method === 'bots.update' && typeof params === 'object' && params !== null && 'updates' in params
      ? params.updates
      : null
  if (typeof updates !== 'object' || updates === null) {
    return 0
  }
  return ('setupEdit' in updates && updates.setupEdit !== undefined) ||
    ('agent' in updates && updates.agent !== undefined) ||
    ('launch' in updates && updates.launch !== undefined && updates.launch !== null)
    ? AGENT_MODEL_CATALOG_REQUEST_TIMEOUT_MS
    : 0
}

/** A reset with a first message waits for replacement plus the first message's delivery budget. */
export function botChatResetTimeoutMs(method: string, params: unknown): number {
  if (method !== 'bots.chat.reset' || typeof params !== 'object' || params === null) {
    return 0
  }
  const firstMessage = (params as { firstMessage?: unknown }).firstMessage
  return typeof firstMessage === 'string' && firstMessage.length > 0
    ? BOT_CHAT_RESET_FIRST_MESSAGE_TIMEOUT_MS
    : 0
}

/** Worktree creation and metadata writes over WSL2/SSH can exceed 60s under load. */
export function workspaceMutationTimeoutMs(method: string, params: unknown): number {
  if (method === 'worktree.create') {
    return WORKTREE_CREATE_TIMEOUT_MS
  }
  if (
    (method === 'agent.launch' || method === 'agent.launchReplay') &&
    isCreateWorktreeLaunch(params)
  ) {
    return WORKTREE_CREATE_TIMEOUT_MS
  }
  if (method === 'worktree.set') {
    return WORKTREE_SET_TIMEOUT_MS
  }
  return 0
}

function isCreateWorktreeLaunch(params: unknown): boolean {
  if (typeof params !== 'object' || params === null || !('target' in params)) {
    return false
  }
  const { target } = params
  return (
    typeof target === 'object' &&
    target !== null &&
    'kind' in target &&
    target.kind === 'create-worktree'
  )
}
