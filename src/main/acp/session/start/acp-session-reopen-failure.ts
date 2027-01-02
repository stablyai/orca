import { z } from 'zod'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { abortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleKey } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  nothingExchangedOn,
  savedItemRecorded,
  type SavedProviderTurnReads
} from '../../../native-chat/agent-session-journal/chat-reads/journal-provider-turn-saved'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import { createLegacyProviderTimelineIdentityScheme } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpRpcError,
  acpAuthRequiredError,
  isAcpAuthenticateFailure,
  temporaryAcpProviderAnswer
} from '../../transport/acp-errors'
import type { AcpDialect, AcpSavedModelProbe } from '../../acp-dialects/acp-dialect'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import type { AcpStructuredOptions } from '../../options/acp-structured-options'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import { acpPromptErrorDetail } from '../../turns/acp-prompt-failure'
import { providerRequestTimeoutOf } from '../../../provider-process/provider-request-timeout'
import { retryAcpRequest } from '../../protocol/acp-request-retry'
import { withAcpStartupDiagnostic } from './acp-startup-diagnostic'

const ACP_RESOURCE_NOT_FOUND = -32002
// Without a `cwd`, OpenCode 2.x lists every folder's sessions.
const sessionListPage = lazyZodSchema(() =>
  z.object({
    sessions: z.array(z.looseObject({ sessionId: z.string(), cwd: z.string() })),
    nextCursor: z.string().nullish()
  })
)
export const ACP_REOPEN_FAILED = 'ACP agent could not reopen its saved session; starting a new one'

export class AcpConversationBackendChanged extends Error {}

export function acpReplacement(key: string, reason: string, replacedAt: number) {
  return { replaces: { key, reason, replacedAt } }
}

export async function reopenAcpSession<Opened>(input: {
  resume: NonNullable<AcpStructuredLaunch['resume']>
  dialect: AcpDialect
  cwd: string
  initialized: InitializeResponse
  connection: AcpStructuredConnection
  assertStarting: () => void
  abandoned: () => boolean
  signal: AbortSignal
  now: () => number
  warn: Parameters<typeof acpReopenTakeover>[2]['warn']
  reopenIn: (cwd: string) => Promise<Opened>
  catchUpOnRestoreFailure?: boolean
}): Promise<
  | { reopened: Opened }
  | { takeover: Awaited<ReturnType<typeof acpReopenTakeover>>; refusal?: AcpAgentError }
> {
  const { resume, dialect, cwd, connection, assertStarting, signal, reopenIn } = input
  const retry = { signal, assertCurrent: assertStarting }
  // A failed listing says nothing about whether the session can reopen.
  const listedIn = dialect.reopenMovesSession
    ? await retryAcpRequest(() => acpListedSessionFolder(resume.sessionId, input), retry)
    : null
  try {
    return { reopened: await reopenIn(listedIn ?? cwd) }
  } catch (refused) {
    let error = refused
    try {
      const movedTo = await retryAcpRequest(
        () => acpSessionOtherFolder(refused, resume.sessionId, cwd, input),
        retry
      )
      if (movedTo) {
        return { reopened: await reopenIn(movedTo) }
      }
    } catch (followFailed) {
      error = followFailed
    }
    if (error instanceof AcpConversationBackendChanged) {
      assertStarting()
      input.warn({
        scope: 'acp-session-replaced',
        reason: 'backend-changed',
        detail: 'backend-changed-after-resume'
      })
      return { takeover: acpReplacement(resume.key, 'backend-changed', input.now()) }
    }
    withAcpStartupDiagnostic(error, connection, dialect)
    const refusal = error instanceof AcpAgentError ? error : undefined
    if (refusal && dialect.reopenRefusedKeepSession?.(refusal)) {
      throw new AgentSessionStartFailure(refusal, 'never')
    }
    return {
      takeover: await acpReopenTakeover(error, resume, {
        over: connection.closed || connection.exited || input.abandoned(),
        now: input.now(),
        warn: input.warn,
        ...(input.catchUpOnRestoreFailure ? { catchUp: true } : {})
      }),
      refusal
    }
  }
}

const SAVED_MODEL_PROBE_TIMEOUT_MS = 5_000

async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  // Prevent an unhandled rejection if abort wins before the underlying call settles.
  promise.catch(() => undefined)
  let onAbort = (): void => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortSignalReason(signal))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([promise, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/** Probes the saved model selector through the agent's model command on an already-open replacement
 *  session so a removed/disabled provider is not mistaken for a signed-out one. */
export function createAcpSavedModelProbe(input: {
  dialect: AcpDialect
  connection: Pick<AcpStructuredConnection, 'sideCommand' | 'subscribe' | 'cancel'>
  options: Pick<AcpStructuredOptions, 'commandReply'>
  initialized: InitializeResponse
  launchVersion?: string | null
  replacementSessionId: string
  signal: AbortSignal
  assertStarting: () => void
  timeoutMs?: number
}): AcpSavedModelProbe {
  const {
    dialect,
    connection,
    options,
    initialized,
    replacementSessionId,
    signal,
    assertStarting
  } = input
  const timeoutMs = Math.min(
    input.timeoutMs ?? SAVED_MODEL_PROBE_TIMEOUT_MS,
    SAVED_MODEL_PROBE_TIMEOUT_MS
  )
  return async (selector) => {
    const modelCommand = dialect.modelCommand
    const requiredVersion = modelCommand?.probesSavedModelFrom
    const version = initialized.agentInfo?.version.trim() || input.launchVersion
    if (
      !modelCommand ||
      !requiredVersion ||
      !connection.sideCommand ||
      !version ||
      !hasReachedAppVersion(version, requiredVersion)
    ) {
      return undefined
    }
    assertStarting()
    let replyText = ''
    let settled = false
    options.commandReply = ''
    const unsubscribe = connection.subscribe((event) => {
      if (
        settled ||
        event.kind !== 'known' ||
        event.notification.sessionId !== replacementSessionId
      ) {
        return
      }
      const { update } = event.notification
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        replyText += update.content.text
      }
    })
    const finishCapture = (): void => {
      if (!settled) {
        settled = true
        unsubscribe()
      }
    }
    const onAbort = (): void => {
      void connection.cancel().catch(() => undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await raceAbort(
        connection.sideCommand(modelCommand.text(selector), timeoutMs, finishCapture),
        signal
      )
      assertStarting()
      if (result.stopReason !== 'end_turn' || !replyText.trim()) {
        return 'inconclusive'
      }
      return modelCommand.reply(replyText)
    } catch (error) {
      assertStarting()
      if (!settled) {
        void connection.cancel().catch(() => undefined)
      }
      if (
        error instanceof AcpAuthRequiredError ||
        (error instanceof AcpAgentError && dialect.authenticationRequired?.(error) === true)
      ) {
        return {
          refused: 'notSignedIn',
          detail: acpPromptErrorDetail(dialect, error)
        }
      }
      return 'inconclusive'
    } finally {
      signal.removeEventListener('abort', onAbort)
      unsubscribe()
      // On an unsettled timeout, keep absorbing until the handshake discards the lane and closes the session.
      if (settled) {
        options.commandReply = null
      }
    }
  }
}

/** Closes the unused replacement session, then fails the start so the chat keeps its saved one. */
export async function failKeepingSavedAcpSession(
  reason: 'keep' | 'signedOut',
  refusal: AcpAgentError,
  connection: Pick<AcpStructuredConnection, 'closeSession'>,
  initialized: InitializeResponse,
  replacementSessionId: string
): Promise<never> {
  if (initialized.agentCapabilities?.sessionCapabilities?.close != null) {
    // OMP deletes a never-prompted session only on session/close, not when its process ends.
    await connection.closeSession(replacementSessionId, 2_000).catch(() => undefined)
  }
  throw reason === 'signedOut'
    ? acpAuthRequiredError(refusal, initialized.authMethods)
    : new AgentSessionStartFailure(refusal, 'never')
}

export async function acpReopenTakeover(
  error: unknown,
  resume: NonNullable<AcpStructuredLaunch['resume']>,
  start: {
    over: boolean
    now: number
    warn: (fields: { scope: string; error?: unknown; reason?: string; detail?: string }) => void
    catchUp?: boolean
  }
): Promise<Pick<AgentSessionProviderHandleLink, 'supersedesKey' | 'replaces'>> {
  if (temporaryAcpProviderAnswer(error)) {
    // Restore already spent its retry budget; an explicit retry gets a fresh flight.
    throw new AgentSessionStartFailure(error, 'never')
  }
  // A replacement session cannot resolve sign-in failure, a typed refusal, a missed deadline or an
  // abandoned start; its own answer would replace the failure the user must see.
  if (
    error instanceof AcpAuthRequiredError ||
    (error instanceof AgentSessionAcquisitionRefusal &&
      error.reason === 'antigravityAuthUnreachable') ||
    isAcpAuthenticateFailure(error) ||
    providerRequestTimeoutOf(error) ||
    start.over
  ) {
    throw error
  }
  // A vault read failure must not fail the start: fall through to warn-and-replace below.
  const mayBeUnsaved = await resume.mayBeUnsaved().catch(() => false)
  if (error instanceof AcpRpcError && error.code === ACP_RESOURCE_NOT_FOUND && mayBeUnsaved) {
    return { supersedesKey: resume.key }
  }
  start.warn({ scope: 'acp-restore-failed', error })
  return acpReplacement(
    resume.key,
    start.catchUp ? 'restore-failed-catch-up' : 'restore-failed',
    start.now
  )
}

/** The folder the agent now keeps a session in that it refused to reopen from `cwd`; null when it
 *  did not refuse for that reason or no longer lists the session elsewhere. */
export async function acpSessionOtherFolder(
  error: unknown,
  sessionId: string,
  cwd: string,
  input: {
    dialect: AcpDialect
    initialized: InitializeResponse
    connection: Pick<AcpStructuredConnection, 'listSessions'>
    assertStarting: () => void
  }
): Promise<string | null> {
  if (
    !(error instanceof AcpAgentError) ||
    isAcpAuthenticateFailure(error) ||
    !input.dialect.sessionInOtherFolder?.(error, sessionId, cwd)
  ) {
    return null
  }
  const listed = await acpListedSessionFolder(sessionId, input)
  return listed === cwd ? null : listed
}

/** The folder the agent lists a session in; null when it cannot list sessions or lists no such one. */
export async function acpListedSessionFolder(
  sessionId: string,
  input: {
    initialized: InitializeResponse
    connection: Pick<AcpStructuredConnection, 'listSessions' | 'kept'>
    assertStarting: () => void
  }
): Promise<string | null> {
  // A kept agent still runs the session where it is; nothing moved.
  if (
    input.connection.kept ||
    input.initialized.agentCapabilities?.sessionCapabilities?.list == null
  ) {
    return null
  }
  let cursor: string | undefined
  do {
    const page = sessionListPage.parse(
      await input.connection.listSessions(cursor ? { cursor } : {})
    )
    input.assertStarting()
    const listed = page.sessions.find((session) => session.sessionId === sessionId)
    if (listed) {
      return listed.cwd
    }
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return null
}

function acpSessionNotRestoredItem(lostKey: string): string {
  return `session-not-restored:${lostKey}`
}

const ACP_POISONED_SESSION_ITEM = 'poisoned-session'

export function acpPoisonedSessionItemId(
  agent: AgentType,
  sessionId: string,
  providerSessionId: string
): string {
  const identity = createLegacyProviderTimelineIdentityScheme({ agent, sessionId }).item({
    namespace: providerSessionId,
    key: { source: 'provider', value: ACP_POISONED_SESSION_ITEM },
    family: 'item',
    thread: providerSessionId
  })
  return agentJournalItemKey(identity)
}

export function acpPoisonedSessionRow(providerSessionId: string): ProviderTimelineEvent {
  return {
    type: 'item.update',
    item: ACP_POISONED_SESSION_ITEM,
    body: { kind: 'status', text: '', presentation: 'poisoned-session' },
    join: { thread: providerSessionId, scope: AGENT_JOURNAL_THREAD_SCOPE }
  }
}

export async function resolveAcpLaunchResume(input: {
  agent: AgentType
  sessionId: string
  dialect: AcpDialect
  providerHandleChain: readonly AgentSessionProviderHandleLink[]
  savedSession: SavedProviderTurnReads
}): Promise<AcpStructuredLaunch['resume']> {
  const head = agentSessionProviderHandleChainHead(input.providerHandleChain)
  if (!head) {
    return null
  }
  const origin = input.dialect.keepStricterAdoptedMode
    ? input.providerHandleChain.findLast((link) => link.origin !== 'resumed')?.origin
    : head.origin
  const poisoned =
    input.dialect.replacesPoisonedSession &&
    (await savedItemRecorded(
      input.savedSession,
      input.sessionId,
      acpPoisonedSessionItemId(input.agent, input.sessionId, head.handle.nativeId)
    ))
  return {
    sessionId: head.handle.nativeId,
    key: agentSessionProviderHandleKey(head.handle),
    cursor: head.handle.resumeCursor,
    ...(origin === 'adopted' ? { adopted: true as const } : {}),
    ...(poisoned ? { poisoned: true } : {}),
    mayBeUnsaved: async () =>
      head.origin === 'created' &&
      (await nothingExchangedOn(input.savedSession, input.sessionId, head.handle.nativeId)),
    lossKeys: input.providerHandleChain.flatMap(({ replaces }) =>
      replaces &&
      (acpIsRestoreFailedReason(replaces.reason) || acpIsBackendReplacementReason(replaces.reason))
        ? [replaces]
        : []
    )
  }
}

function acpIsRestoreFailedReason(reason: string | undefined): boolean {
  return (
    reason === 'restore-failed' ||
    reason === 'restore-failed-catch-up' ||
    reason === 'mcp-servers-changed'
  )
}

function acpIsBackendReplacementReason(reason: string | undefined): boolean {
  return reason === 'backend-changed' || reason === 'poisoned'
}

export function acpVerifyReplacementSession(
  acceptedSessionId: string,
  previousSessionId: string | undefined,
  takeover: { replaces?: { reason: string } } | null
): void {
  if (takeover && acceptedSessionId === previousSessionId) {
    throw new AgentSessionStartFailure(
      new Error('ACP agent reused the previous session ID'),
      'never'
    )
  }
}

export function acpSessionNotRestoredRow(
  lostKey: string,
  providerSessionId: string,
  agentName: string,
  reason: string
): ProviderTimelineEvent[] {
  // `mcp-servers-changed` replaces before any reopen attempt, so it must not say the reopen failed.
  // A poisoned session names no cause: a sign-in change is one, media over agy's budget another.
  const kind =
    reason === 'backend-changed'
      ? 'sessionBackendChanged'
      : reason === 'mcp-servers-changed'
        ? 'sessionReplacedForMcpServers'
        : reason === 'restore-failed-catch-up' || reason === 'poisoned'
          ? 'sessionRestoredWithHistory'
          : 'sessionNotRestored'
  const row = agentSessionFailureWords(agentSessionFailureFact(kind), { surface: 'row', agentName })
  return [
    {
      type: 'item.update',
      item: acpSessionNotRestoredItem(lostKey),
      lossWarning: true,
      body: { kind: 'status', tone: 'warning', ...row },
      join: { thread: providerSessionId }
    }
  ]
}
