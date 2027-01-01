import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  tryForkIdleExternallyLockedCodexThread,
  type CodexForkCleanup
} from './codex-external-lock-fork'
import {
  isCodexAppServerRequestError,
  type CodexAppServerRequestError
} from '../../app-server/codex-app-server-request-error'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import {
  codexThreadStuckOnOrcaServer,
  waitForCodexThreadClosings,
  waitForCodexWriterRelease
} from '../../app-server/codex-thread-closings'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { forgetArchivedWorkerThread } from '../../history/archive/codex-archived-worker-threads'
import {
  cancelCodexThreadArchive,
  isCodexThreadArchived,
  reindexRestoredCodexThread,
  restoreCodexThread
} from '../../history/archive/codex-thread-archive'
import type { CodexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import { readCodexThreadId } from '../../app-server/codex-structured-thread-facts'
import {
  readCodexSandboxPolicy,
  type CodexSandboxPolicy
} from '../launch/codex-structured-sandbox-policy'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'

export type CodexOpenedThread = {
  threadId: string
  reportedPermissionMode?: string | null
  supersededThreadId?: string
  forkedFromThreadId?: string
  thread?: Record<string, unknown>
  historyMode?: 'legacy' | 'paginated'
  model?: string
  modelProvider?: string
  /** Confirmed only when the built-in `openai` provider uses OpenAI's own endpoint. */
  modelProviderDefaultEndpoint?: boolean
  effort?: string | null
  /** Present, including null, only when this app-server reports the effective tier. */
  serviceTier?: string | null
  sandbox?: CodexSandboxPolicy
  /** Absent when an older app-server resumes the thread. */
  collaborationMode?: unknown
  ephemeral?: true
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

const CONFIG_READ_TIMEOUT_MS = 2_000
// `config/read` fills in Codex's built-in ChatGPT endpoint; any other value is an override.
const OFFICIAL_CHATGPT_ENDPOINTS: ReadonlySet<string> = new Set([
  'https://chatgpt.com/backend-api',
  'https://gov.chatgpt.com/backend-api'
])

function isOfficialChatGptEndpoint(value: string | null): boolean {
  return value === null || OFFICIAL_CHATGPT_ENDPOINTS.has(value.trim().replace(/\/+$/, ''))
}

/** Built-in `openai` may still point at a custom endpoint (`openai_base_url`, `chatgpt_base_url`)
 *  that rejects Codex's orphan tool outputs, so only a config without overrides confirms it. */
async function readOpenAiDefaultEndpoint(
  connection: Pick<CodexAppServerConnection, 'request'>,
  cwd: string,
  timeoutMs: number | null | undefined
): Promise<boolean | undefined> {
  try {
    const response = await connection.request(
      'config/read',
      { cwd },
      {
        timeoutMs:
          timeoutMs === null || timeoutMs === undefined
            ? CONFIG_READ_TIMEOUT_MS
            : Math.min(timeoutMs, CONFIG_READ_TIMEOUT_MS)
      }
    )
    const config = asRecord(asRecord(response)?.config)
    if (!config) {
      return undefined
    }
    return (
      nonEmptyString(config.openai_base_url) === null &&
      isOfficialChatGptEndpoint(nonEmptyString(config.chatgpt_base_url))
    )
  } catch {
    return undefined
  }
}

/** Only this thread-specific resume error proves no rollout; archived resumes report "is archived". */
function isCodexNoRolloutError(
  error: unknown,
  threadId: string
): error is CodexAppServerRequestError {
  return (
    isCodexAppServerRequestError(error) &&
    error.method === 'thread/resume' &&
    error.code === -32600 &&
    error.message.endsWith(`no rollout found for thread id ${threadId}`)
  )
}

/** Codex refuses to resume an archived thread until it is unarchived; it is the same conversation. */
function isCodexArchivedThreadError(
  error: unknown,
  threadId: string
): error is CodexAppServerRequestError {
  return (
    isCodexAppServerRequestError(error) &&
    error.method === 'thread/resume' &&
    error.code === -32600 &&
    /\b(?:session|thread)\s+(\S+)\s+is archived\b/i.exec(error.message)?.[1] === threadId
  )
}

function isCodexActiveWriterError(
  error: unknown,
  threadId: string
): error is CodexAppServerRequestError {
  return (
    isCodexAppServerRequestError(error) &&
    error.method === 'thread/resume' &&
    error.code === -32600 &&
    /\bthread\s+(\S+)\s+already has an active writer\b/i.exec(error.message)?.[1] === threadId
  )
}

/** Codex 0.174 keeps a thread's writer when saving fails at close, so this server can't reopen it. */
function isCodexStuckWriterError(
  error: unknown,
  threadId: string
): error is CodexAppServerRequestError {
  return (
    isCodexAppServerRequestError(error) &&
    error.method === 'thread/resume' &&
    error.code === -32603 &&
    /\bthread\s+(\S+)\s+already has a live local writer\b/i.exec(error.message)?.[1] === threadId
  )
}

/** Set keys merge after Codex's inheritance filter, preserving Orca identity under inherit = core. */
function shellEnvironmentSetConfig(
  env: Record<string, string> | undefined
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env ?? {}).map(([key, value]) => [`shell_environment_policy.set.${key}`, value])
  )
}

function isOrcaOwnedActiveWriterError(error: CodexAppServerRequestError): boolean {
  return isPlainRecord(error.data) && error.data.orcaOwnedWriter === true
}

function recoverExternallyLockedThread(
  input: {
    connection: Pick<CodexAppServerConnection, 'request'>
    error: CodexAppServerRequestError
    stuckWriter: boolean
    resumeThreadId: string
    heldByOtherSession?: boolean | (() => boolean)
    ephemeral?: boolean
    rolloutHome?: string | null
    threadSettings: Record<string, unknown>
    config: Record<string, unknown>
    threadConfig?: Record<string, unknown>
    model?: string
    timeoutMs: number | null | undefined
    signal?: AbortSignal
  } & CodexForkCleanup
): Promise<Record<string, unknown> | null> {
  const isHeldByOtherSession =
    typeof input.heldByOtherSession === 'function'
      ? input.heldByOtherSession
      : () => input.heldByOtherSession === true
  if (
    input.stuckWriter ||
    codexThreadStuckOnOrcaServer(input.resumeThreadId) ||
    isOrcaOwnedActiveWriterError(input.error) ||
    isHeldByOtherSession() ||
    input.ephemeral
  ) {
    return Promise.resolve(null)
  }
  return tryForkIdleExternallyLockedCodexThread({
    connection: input.connection,
    sourceThreadId: input.resumeThreadId,
    rolloutHome: input.rolloutHome,
    isHeldByOtherSession,
    threadSettings: input.threadSettings,
    config: input.config,
    threadConfig: input.threadConfig,
    model: input.model,
    timeoutMs: input.timeoutMs,
    signal: input.signal,
    onForkSent: input.onForkSent,
    onForkLeft: input.onForkLeft
  })
}

/** What the opens of one start learned about the saved thread they resume. */
type CodexResumeEvidence = { archived: boolean }

export async function openCodexThread(
  connection: Pick<CodexAppServerConnection, 'request' | 'markOutdated'>,
  launch: CodexForkCleanup & {
    cwd: string
    /** null is the user's own home. */
    codexHome?: string | null
    resumeThreadId: string | null
    supersedeIfUnsaved?: boolean
    heldByOtherSession?: boolean | (() => boolean)
    rolloutHome?: string | null
    permissionPolicy?: CodexStructuredPermissionPolicy
    /** Avoid a duplicate base prompt caused by switching models on the first turn. */
    model?: string
    threadConfig?: Record<string, unknown>
    commandEnv?: Record<string, string>
    developerInstructions?: string
    ephemeral?: boolean
    resumeEvidence?: CodexResumeEvidence
  },
  /** null: no deadline; the start that opens the thread bounds it (`signal`). */
  timeoutMs: number | null | undefined,
  signal?: AbortSignal
): Promise<CodexOpenedThread> {
  const resumeThreadId = launch.resumeThreadId
  const config = { ...launch.threadConfig, ...shellEnvironmentSetConfig(launch.commandEnv) }
  const threadSettings = {
    cwd: launch.cwd,
    ...launch.permissionPolicy,
    ...(Object.keys(config).length > 0 ? { config } : {}),
    // On resume too: Codex doesn't save these, and a compaction rebuilds the context without them.
    ...(launch.developerInstructions ? { developerInstructions: launch.developerInstructions } : {})
  }
  const startThread = (): Promise<unknown> => {
    throwIfSignalAborted(signal)
    return connection.request(
      'thread/start',
      {
        ...threadSettings,
        // Codex shows a server's form in Full Access only on a user thread.
        threadSource: 'user',
        ...(launch.ephemeral ? { ephemeral: true } : {}),
        ...(launch.model ? { model: launch.model } : {})
      },
      { timeoutMs }
    )
  }
  let supersededThreadId: string | undefined
  let forkedFromThreadId: string | undefined
  let opened: unknown
  if (!resumeThreadId) {
    opened = await startThread()
  } else {
    // Omitting model preserves the resumed thread's model, provider and effort.
    const resumeParams = {
      threadId: resumeThreadId,
      ...threadSettings
    }
    const requestResume = (): Promise<unknown> => {
      throwIfSignalAborted(signal)
      return connection.request(
        'thread/resume',
        { ...resumeParams, excludeTurns: true },
        { timeoutMs }
      )
    }
    let retriedClosing = false
    let retriedWriter = false
    const resume = (): Promise<unknown> =>
      requestResume().catch(async (error: unknown) => {
        if (
          !retriedClosing &&
          isCodexAppServerRequestError(error) &&
          error.method === 'thread/resume' &&
          error.code === -32600 &&
          /\bthread\s+(\S+)\s+is closing\b/i.exec(error.message)?.[1] === resumeThreadId
        ) {
          retriedClosing = true
          await waitForCodexThreadClosings(resumeThreadId, signal)
          return resume()
        }
        if (!retriedWriter && isCodexActiveWriterError(error, resumeThreadId)) {
          retriedWriter = true
          await waitForCodexWriterRelease(resumeThreadId, signal)
          return resume()
        }
        throw error
      })
    // A retry without a refused MCP server must still protect an archived conversation.
    const evidence = launch.resumeEvidence ?? { archived: false }
    const codexHome = launch.codexHome === null ? getSystemCodexHomePath() : launch.codexHome
    try {
      await cancelCodexThreadArchive(resumeThreadId)
      opened = await resume().catch(async (error: unknown) => {
        if (!isCodexArchivedThreadError(error, resumeThreadId)) {
          // An account home that never saw the archive only finds the rollout gone.
          if (
            codexHome &&
            isCodexNoRolloutError(error, resumeThreadId) &&
            (await isCodexThreadArchived(resumeThreadId, codexHome))
          ) {
            evidence.archived = true
            if (await restoreCodexThread(resumeThreadId, codexHome)) {
              return resume()
            }
          }
          throw error
        }
        evidence.archived = true
        throwIfSignalAborted(signal)
        await connection
          .request('thread/unarchive', { threadId: resumeThreadId }, { timeoutMs })
          .catch(async (unarchiveError: unknown) => {
            // Something else already unarchived it; the retry below reopens it.
            if (
              !isCodexAppServerRequestError(unarchiveError) ||
              !/\bno archived rollout found for thread id\b/i.test(unarchiveError.message)
            ) {
              throw Object.assign(error, { cause: unarchiveError })
            }
            if (codexHome) {
              await reindexRestoredCodexThread(resumeThreadId, codexHome)
            }
          })
        const reopened = await resume()
        await forgetArchivedWorkerThread(resumeThreadId)
        return reopened
      })
    } catch (error) {
      throwIfSignalAborted(signal)
      const stuckWriter = isCodexStuckWriterError(error, resumeThreadId)
      if (stuckWriter) {
        connection.markOutdated?.(resumeThreadId)
      }
      if (stuckWriter || isCodexActiveWriterError(error, resumeThreadId)) {
        const forked = await recoverExternallyLockedThread({
          connection,
          error,
          stuckWriter,
          resumeThreadId,
          heldByOtherSession: launch.heldByOtherSession,
          ephemeral: launch.ephemeral,
          rolloutHome: launch.rolloutHome,
          threadSettings,
          config,
          threadConfig: launch.threadConfig,
          model: launch.model,
          timeoutMs,
          signal,
          onForkSent: launch.onForkSent,
          onForkLeft: launch.onForkLeft
        })
        if (forked) {
          opened = forked
          forkedFromThreadId = resumeThreadId
        } else {
          throw withProviderDiagnostic(
            Object.assign(
              new AgentSessionAcquisitionRefusal(
                error.message,
                stuckWriter || codexThreadStuckOnOrcaServer(resumeThreadId)
                  ? 'conversationHeldByOrcaServer'
                  : 'conversationOpenElsewhere'
              ),
              { cause: error }
            ),
            providerDiagnostic(error.providerDiagnostic?.text ?? error.message, 'log')
          )
        }
      } else {
        if (!isCodexNoRolloutError(error, resumeThreadId)) {
          throw error
        }
        if (!launch.supersedeIfUnsaved || evidence.archived) {
          throw withProviderDiagnostic(
            Object.assign(
              new AgentSessionAcquisitionRefusal(error.message, 'savedConversationMissing'),
              { cause: error }
            ),
            providerDiagnostic(error.providerDiagnostic?.text ?? error.message, 'log')
          )
        }
        supersededThreadId = resumeThreadId
        opened = await startThread()
      }
    }
  }
  const threadId = readCodexThreadId(opened)
  if (!threadId) {
    throw new Error('codex app-server did not name the thread it opened')
  }
  const threadChanged =
    supersededThreadId === undefined && forkedFromThreadId === undefined && resumeThreadId
  if (threadChanged && threadId !== resumeThreadId) {
    throw new Error(`codex app-server resumed ${threadId} instead of ${resumeThreadId}`)
  }
  const result = opened as Record<string, unknown>
  const thread =
    typeof result.thread === 'object' && result.thread !== null
      ? (result.thread as Record<string, unknown>)
      : {}
  const model = nonEmptyString(result.model)
  const modelProvider = nonEmptyString(result.modelProvider) ?? nonEmptyString(thread.modelProvider)
  const modelProviderDefaultEndpoint =
    modelProvider === 'openai'
      ? await readOpenAiDefaultEndpoint(connection, launch.cwd, timeoutMs)
      : undefined
  const effort = nonEmptyString(result.reasoningEffort)
  const serviceTierKnown = Object.hasOwn(result, 'serviceTier')
  const serviceTier = nonEmptyString(result.serviceTier)
  const sandbox = readCodexSandboxPolicy(result.sandbox)
  const started = !resumeThreadId || supersededThreadId !== undefined
  const ephemeral = thread.ephemeral === true || (launch.ephemeral === true && started)
  const collaborationMode = started ? { mode: 'default' } : result.collaborationMode
  return {
    threadId,
    reportedPermissionMode: reportedCodexPermissionMode(result),
    ...(supersededThreadId === undefined ? {} : { supersededThreadId }),
    ...(forkedFromThreadId === undefined ? {} : { forkedFromThreadId }),
    thread,
    ...(ephemeral ? { ephemeral: true as const } : {}),
    ...(thread.historyMode === 'legacy' || thread.historyMode === 'paginated'
      ? { historyMode: thread.historyMode }
      : {}),
    ...(model ? { model } : {}),
    ...(modelProvider ? { modelProvider } : {}),
    ...(modelProviderDefaultEndpoint === undefined ? {} : { modelProviderDefaultEndpoint }),
    ...(effort || result.reasoningEffort === null ? { effort } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(collaborationMode ? { collaborationMode } : {}),
    ...(serviceTierKnown ? { serviceTier } : {})
  }
}

/** Unrecognized policies remain the agent's settings rather than a guessed Orca mode. */
export function reportedCodexPermissionMode(reply: Record<string, unknown>): string | null {
  const approval = reply.approvalPolicy ?? reply.approval_policy
  const reviewer = reply.approvalsReviewer ?? reply.approvals_reviewer
  const sandbox = reply.sandbox
  const sandboxType =
    typeof sandbox === 'object' && sandbox !== null && 'type' in sandbox ? sandbox.type : sandbox
  const readOnly = sandboxType === 'readOnly' || sandboxType === 'read-only'
  const workspace = sandboxType === 'workspaceWrite' || sandboxType === 'workspace-write'
  const full = sandboxType === 'dangerFullAccess' || sandboxType === 'danger-full-access'
  if (approval === 'on-request' && reviewer === 'user' && readOnly) {
    return 'ask'
  }
  if (approval === 'on-request' && reviewer === 'auto_review' && workspace) {
    return 'auto'
  }
  if (readOnly) {
    return 'read-only'
  }
  if (full && approval === 'never') {
    return 'full-access'
  }
  // Orca's Ask is read-only, so a writable workspace is never named Ask: it edits without asking.
  return null
}
