// Helper routines for MuseMspSession: open/resume negotiation, subagent hydration, and gap backfill.

import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import type {
  AgentSessionProviderHandle,
  AgentSessionProviderHandleLink
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentSessionProviderHandleKey,
  isAgentSessionProviderResumeCursor
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionCommandRun,
  StructuredAgentSessionLifecycleEvent
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { noteProfileSignIn } from '../../managed-data-accounts/profile-sign-in-marks'
import type { MspConnection } from './msp-connection'
import {
  MUSE_LOSS_WARNING_KINDS,
  buildMuseSessionConfig,
  isMuseLossWarningReason,
  type MuseMspResolvedLaunch
} from './msp-launch'
import { buildMuseReportedOptions, parseMuseModelCatalog } from './msp-options'
import type { MuseMspPrompts } from './msp-prompts'
import {
  MSP_ERROR_CODES,
  MspRpcError,
  isMspAuthError,
  mspSessionResumeResultSchema,
  mspSessionStartResultSchema,
  type MspSessionConfig,
  type MspSessionSnapshot
} from './msp-protocol'
import type { MuseMspSubagents } from './msp-subagents'

const OPEN_TIMEOUT_MS = 30_000

export async function openOrResumeMuseSession(input: {
  connection: MspConnection
  launch: MuseMspResolvedLaunch
  sessionConfig: MspSessionConfig | undefined
  signal: AbortSignal
}): Promise<{
  session: MspSessionSnapshot
  viewCursor: string
  newConversation: boolean
  resumeNotFound?: boolean
}> {
  const { connection, launch, sessionConfig, signal } = input
  const startNew = async () => {
    const { result } = await connection.command(
      'session/start',
      {
        workspaceRoot: launch.cwd,
        ...(launch.approvalMode ? { approvalMode: launch.approvalMode } : {}),
        ...(sessionConfig ? { config: sessionConfig } : {})
      },
      { timeoutMs: OPEN_TIMEOUT_MS, signal }
    )
    const parsed = mspSessionStartResultSchema.parse(result)
    return { session: parsed.session, viewCursor: parsed.viewCursor, newConversation: true }
  }

  if (!launch.resumeSessionId) {
    return startNew()
  }

  const parseResumed = (result: unknown) => {
    const parsed = mspSessionResumeResultSchema.parse(result)
    if (parsed.session.sessionId !== launch.resumeSessionId) {
      throw new Error('Muse resumed a different session id than requested')
    }
    return { session: parsed.session, viewCursor: parsed.viewCursor, newConversation: false }
  }

  try {
    const { result } = await connection.command(
      'session/resume',
      {
        sessionId: launch.resumeSessionId,
        excludeItems: true,
        ...(launch.resumeCursor ? { cursor: launch.resumeCursor } : {}),
        ...(sessionConfig ? { config: sessionConfig } : {})
      },
      { timeoutMs: OPEN_TIMEOUT_MS, signal }
    )
    return parseResumed(result)
  } catch (error) {
    if (
      !(error instanceof MspRpcError) ||
      (error.code !== MSP_ERROR_CODES.notFound &&
        error.code !== MSP_ERROR_CODES.viewTruncated &&
        error.code !== MSP_ERROR_CODES.boundaryPruned)
    ) {
      throw error
    }
    if (launch.resumeCursor && error.code !== MSP_ERROR_CODES.notFound) {
      const { result } = await connection.command(
        'session/resume',
        {
          sessionId: launch.resumeSessionId,
          excludeItems: true,
          ...(sessionConfig ? { config: sessionConfig } : {})
        },
        { timeoutMs: OPEN_TIMEOUT_MS, signal }
      )
      return parseResumed(result)
    }
    const started = await startNew()
    return error.code === MSP_ERROR_CODES.notFound ? { ...started, resumeNotFound: true } : started
  }
}

export async function hydrateMuseSubagents(input: {
  connection: MspConnection
  mspSessionId: string
  subagents: MuseMspSubagents
  applyEvents: (events: ProviderTimelineEvent[]) => void
}): Promise<'loaded' | 'failed'> {
  const { connection, mspSessionId, subagents, applyEvents } = input
  if (connection.closed) {
    return 'loaded'
  }
  let res: { subagents?: Record<string, unknown>[] } | null
  try {
    res = await connection.request<{ subagents?: Record<string, unknown>[] }>('subagent/list', {
      sessionId: mspSessionId
    })
  } catch {
    return connection.closed ? 'loaded' : 'failed'
  }
  const at = Date.now()
  for (const row of res?.subagents ?? []) {
    const subagentId = typeof row.subagentId === 'string' ? row.subagentId : undefined
    if (!subagentId) {
      continue
    }
    const events = subagents.handleSubagentItem(
      {
        itemId: `roster:${subagentId}`,
        kind: 'subagent',
        subagentId,
        ...(typeof row.childSessionId === 'string' ? { childSessionId: row.childSessionId } : {}),
        ...(typeof row.parentSubagentId === 'string'
          ? { parentSubagentId: row.parentSubagentId }
          : {}),
        ...(typeof row.agentPath === 'string' ? { agentPath: row.agentPath } : {}),
        ...(typeof row.name === 'string' ? { objective: row.name } : {}),
        ...(typeof row.controlStatus === 'string' ? { controlStatus: row.controlStatus } : {}),
        status:
          row.controlStatus === 'closed' || row.controlStatus === 'cancelled'
            ? 'cancelled'
            : row.controlStatus === 'failed'
              ? 'failed'
              : row.controlStatus === 'completed'
                ? 'completed'
                : 'inProgress'
      },
      at
    )
    if (events.length > 0) {
      applyEvents(events)
    }
  }
  return 'loaded'
}

export async function fillMuseViewGap(input: {
  connection: MspConnection
  mspSessionId: string
  after: string | undefined
  next: string | undefined
  onNotification: (method: string, params: unknown, cursor?: string) => void
}): Promise<void> {
  const { connection, mspSessionId, after, next, onNotification } = input
  if (!after || connection.closed) {
    return
  }
  try {
    const page = await connection.request<{
      events?: { method?: string; params?: unknown; viewCursor?: string }[]
    }>('view/page', {
      sessionId: mspSessionId,
      cursor: after,
      direction: 'forward',
      limit: 200
    })
    for (const ev of page?.events ?? []) {
      if (next && ev.viewCursor === next) {
        break
      }
      if (typeof ev.method === 'string') {
        onNotification(ev.method, ev.params, ev.viewCursor)
      }
    }
  } catch {
    // Gap recovery is best-effort.
  }
}

export async function initializeAndOpenMuseSession(input: {
  connection: MspConnection
  launch: MuseMspResolvedLaunch
  signal: AbortSignal
  onStartingMcpServers?: (names: readonly string[]) => void
}) {
  const { connection, launch, signal, onStartingMcpServers } = input
  signal.throwIfAborted()
  await connection.initialize({
    experimentalApi: true,
    userInputDialogs: true,
    requestedCapabilities: ['sessionMcp', 'sessionRename', 'userShell'],
    timeoutMs: OPEN_TIMEOUT_MS
  })

  // Muse changes this list server-side, so an unreadable one must not stop the chat (#90405).
  const catalog = await connection
    .request('model/list', {}, { timeoutMs: OPEN_TIMEOUT_MS, signal })
    .then((raw) => (raw ? parseMuseModelCatalog(raw) : null))
    .catch(() => null)

  const sessionConfig = buildMuseSessionConfig(launch, connection.grantedCapabilities)
  const startingMcp = sessionConfig?.mcpServers ? Object.keys(sessionConfig.mcpServers) : []
  if (startingMcp.length > 0) {
    onStartingMcpServers?.(startingMcp)
  }

  try {
    const opened = await openOrResumeMuseSession({
      connection,
      launch,
      sessionConfig,
      signal
    })
    noteProfileSignIn('muse', launch.env, true)
    return { ...opened, catalog }
  } catch (error) {
    if (isMspAuthError(error)) {
      noteProfileSignIn('muse', launch.env, false)
    }
    throw error
  } finally {
    if (startingMcp.length > 0) {
      onStartingMcpServers?.([])
    }
  }
}

export function finalizeMuseMspExit(input: {
  error: Error
  expected: boolean
  requestedClose: boolean
  at: number
  sessionId: string
  fence: number
  generation: string
  lane: JsonlRpcTimelineLane | undefined
  prompts: MuseMspPrompts | undefined
  subagents: MuseMspSubagents | undefined
  activeCompactTurn: StructuredAgentSessionCommandRun | null
  clearActiveCompactTurn: () => void
  onLifecycle: (event: StructuredAgentSessionLifecycleEvent) => void
}): void {
  const { error, expected, requestedClose, at, lane, prompts, subagents } = input
  if (prompts) {
    const withdrawn = prompts.withdrawAll('agentEnded', false)
    if (withdrawn.length > 0) {
      lane?.apply(withdrawn)
    }
  }
  if (input.activeCompactTurn) {
    lane?.forgetCommand(input.activeCompactTurn.turnId)
    input.clearActiveCompactTurn()
  }
  subagents?.dispose(at)
  lane?.finalize({
    type: 'session.ended',
    verdict:
      expected || requestedClose
        ? { state: 'interrupted', completedAt: at }
        : { state: 'unverifiable' },
    endedAt: at
  })
  input.onLifecycle({
    type: 'ended',
    sessionId: input.sessionId,
    reason: error.message,
    cause: expected || requestedClose ? 'requested-close' : 'unexpected-exit',
    fence: input.fence,
    acquisitionGeneration: input.generation,
    observedAt: at
  })
}

export function createMuseMspTimelineLane(input: {
  sessionId: string
  namespace: string
  generation: string
  sink: NonNullable<ReturnType<typeof providerTimelineSink>>
  pauseReading: () => void
  resumeReading: () => void
  heldSends: Set<string>
  pendingTurnItems: Map<string, string>
  onSettled?: (entry: {
    sessionId: string
    clientMessageId: string
    outcome: AgentSessionDispatchOutcome
  }) => void
  onLaneFailed: (reason: string) => void
}) {
  const { sessionId, namespace, generation, sink, heldSends, pendingTurnItems } = input
  return new JsonlRpcTimelineLane({
    sink,
    sessionId,
    agent: 'muse',
    generation,
    namespace,
    pauseReading: input.pauseReading,
    resumeReading: input.resumeReading,
    onInputAccepted: (clientMessageId) => {
      heldSends.delete(clientMessageId)
      const providerItemId = pendingTurnItems.get(clientMessageId)
      pendingTurnItems.delete(clientMessageId)
      input.onSettled?.({
        sessionId,
        clientMessageId,
        outcome: {
          state: 'accepted',
          providerIdentity: {
            provider: 'legacy',
            agent: 'muse',
            sessionId,
            recordId: providerItemId ?? `user:${clientMessageId}`
          }
        }
      })
    },
    onFailed: input.onLaneFailed
  })
}

export function routeMuseServerRequest(input: {
  method: string
  params: unknown
  prompts: MuseMspPrompts | undefined
  threadId: string
  liveTurnId: string | null
  applyEvents: (events: ProviderTimelineEvent[]) => void
}): Record<string, unknown> {
  const join = { thread: input.threadId, ...(input.liveTurnId ? { turn: input.liveTurnId } : {}) }
  if (input.method === 'approval/request') {
    const events = input.prompts?.receiveApproval(input.params, join)
    if (events?.length) {
      input.applyEvents(events)
    }
    return {}
  }
  if (input.method === 'userInput/request') {
    const events = input.prompts?.receiveUserInput(input.params, join)
    if (events?.length) {
      input.applyEvents(events)
    }
    return {}
  }
  throw new MspRpcError(-32601, `Unsupported MSP server request: ${input.method}`)
}

export function buildMuseStartWarningRows(input: {
  providerSessionId: string
  priorLosses?: readonly NonNullable<AgentSessionProviderHandleLink['replaces']>[]
  replaced?: AgentSessionProviderHandleLink['replaces']
}): ProviderTimelineEvent[] {
  const entries = [...(input.priorLosses ?? []), ...(input.replaced ? [input.replaced] : [])]
  const rows: ProviderTimelineEvent[] = []
  for (const { key, reason } of entries) {
    if (!isMuseLossWarningReason(reason)) {
      continue
    }
    const row = agentSessionFailureWords(agentSessionFailureFact(MUSE_LOSS_WARNING_KINDS[reason]), {
      surface: 'row',
      agentName: 'Muse'
    })
    rows.push({
      type: 'item.update',
      // Keep ACP's item key so legacy acp/muse chats dedupe existing loss warnings after migration.
      item: `session-not-restored:${key}`,
      lossWarning: true,
      body: { kind: 'status', tone: 'warning', ...row },
      join: { thread: input.providerSessionId }
    })
  }
  return rows
}

/** Muse resumes without a cursor, but a handle with an empty or oversized one is refused whole. */
export function museResumeCursor(
  viewCursor: string
): Pick<AgentSessionProviderHandle, 'resumeCursor'> {
  return isAgentSessionProviderResumeCursor(viewCursor) ? { resumeCursor: viewCursor } : {}
}

export function buildMuseSessionOpenResult(input: {
  sessionId: string
  viewCursor: string
  newConversation: boolean
  previous: AgentSessionProviderHandleLink | null
  unsaved?: boolean
  resumeSessionId: string | null
  fence: number
  model: string | undefined
  effort: string | undefined
  catalog: ReturnType<typeof parseMuseModelCatalog> | null
  linkId: string
  transport: 'muse-msp'
}) {
  if (
    !input.newConversation &&
    input.resumeSessionId &&
    input.sessionId !== input.resumeSessionId
  ) {
    throw new Error('Muse resumed a different session id than requested')
  }
  const now = Date.now()
  const previousKey = input.previous
    ? agentSessionProviderHandleKey(input.previous.handle)
    : undefined
  const link: AgentSessionProviderHandleLink = {
    linkId: input.linkId,
    handle: {
      transport: input.transport,
      agent: 'muse',
      nativeId: input.sessionId,
      ...museResumeCursor(input.viewCursor)
    },
    origin: input.newConversation ? 'created' : 'resumed',
    mintedAtFence: input.fence,
    observedAt: now,
    ...(input.newConversation && previousKey
      ? input.unsaved
        ? { supersedesKey: previousKey }
        : { replaces: { key: previousKey, reason: 'restore-failed' as const, replacedAt: now } }
      : {})
  }
  return {
    link,
    result: {
      newConversation: input.newConversation,
      link,
      reportedOptions: buildMuseReportedOptions({ model: input.model, effort: input.effort }),
      steering: 'inject' as const,
      ...(input.catalog
        ? {
            catalogListing: {
              models: input.catalog.models,
              ...(input.catalog.defaultModelId
                ? { configuredDefault: { modelId: input.catalog.defaultModelId } }
                : {})
            }
          }
        : {})
    }
  }
}

export function persistMuseResumeCursor(input: {
  sessionId: string
  mspSessionId: string
  viewCursor: string
  fence: number
  linkId: string
  transport: 'muse-msp'
  persistResumePoint: (entry: {
    sessionId: string
    fence: number
    handle: AgentSessionProviderHandle
  }) => Promise<void>
  logger: StructuredAgentSessionLogger
  /** One log line per failing stretch: every turn saves again. */
  saveState: { failing: boolean }
}): AgentSessionProviderHandleLink {
  const handle = {
    transport: input.transport,
    agent: 'muse' as const,
    nativeId: input.mspSessionId,
    ...museResumeCursor(input.viewCursor)
  }
  void input.persistResumePoint({ sessionId: input.sessionId, fence: input.fence, handle }).then(
    () => {
      input.saveState.failing = false
    },
    (error: unknown) => {
      if (!input.saveState.failing) {
        input.logger.warn('Muse resume cursor was not persisted', {
          scope: 'muse-resume-cursor',
          sessionId: input.sessionId,
          error
        })
      }
      input.saveState.failing = true
    }
  )
  return {
    linkId: input.linkId,
    handle,
    origin: 'resumed',
    mintedAtFence: input.fence,
    observedAt: Date.now()
  }
}
