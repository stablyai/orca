import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { agentSessionProviderHandleLinkId } from '../../runtime/agent-session/ownership/agent-session-provider-handle-link-id'
import type { AcpConversationBackend } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpSessionStarted } from '../protocol/acp-session-setup'
import { ACP_HANDLE_TRANSPORT } from '../session/acp-structured-agent-definitions'
import {
  ACP_OPTION_WRITE_TIMEOUT_MS,
  type AcpStructuredSessionAdapterDeps
} from '../session/acp-structured-session-adapter-deps'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import {
  acpIsBackendReplacementReason,
  type acpReopenTakeover
} from '../session/start/acp-session-reopen-failure'
import { AcpAuthRequiredError, isAcpAuthenticateFailure } from '../transport/acp-errors'
import { applyAcpSessionOption } from './acp-session-option-write'
import type { AcpStructuredOptions } from './acp-structured-options'

type AcpResumeCursorSession = Pick<
  AcpStructuredChild,
  | 'sessionId'
  | 'fence'
  | 'spec'
  | 'options'
  | 'lane'
  | 'resumeCursor'
  | 'persistedResumeCursor'
  | 'resumeCursorWriteRevision'
  | 'resumeCursorWrite'
  | 'syncResumeCursor'
>

export async function completeAcpHandshakeLink(
  input: {
    launch: AcpStructuredLaunch
    connection: AcpStructuredConnection
    options: AcpStructuredOptions
    acquire: { fence: number }
    deps: Pick<AcpStructuredSessionAdapterDeps, 'optionWriteTimeoutMs' | 'now' | 'mintLinkId'>
    signal: AbortSignal
  },
  started: AcpSessionStarted,
  takeover: Parameters<typeof buildAcpHandshakeLink>[0]['takeover']
): Promise<ReturnType<typeof buildAcpHandshakeLink>> {
  const { launch, connection, options, acquire, deps, signal } = input
  const { spec } = launch
  const backend = spec.conversationBackend
  const kept = Boolean(connection.kept)
  if (started.kind === 'new' && launch.launchModel) {
    options.adoptLaunchModel(launch.launchModel)
  }
  const bound = {
    agent: spec.agent,
    timeoutMs: deps.optionWriteTimeoutMs ?? ACP_OPTION_WRITE_TIMEOUT_MS,
    signal
  }
  const write = (key: 'model' | 'effort', value: string) =>
    applyAcpSessionOption({ spec, connection, options }, { key, value }, bound)
  const restoredModel = !kept
    ? started.kind === 'new'
      ? backend && acpIsBackendReplacementReason(takeover?.replaces?.reason)
        ? await restoreReplacementModel(input, backend, write)
        : undefined
      : backend?.offeredResumeModel?.(launch.resume?.cursor, started.response)
    : undefined
  if (started.kind !== 'new' && restoredModel && options.concreteModelId() !== restoredModel) {
    await write('model', restoredModel)
    if (options.concreteModelId() !== restoredModel) {
      throw new Error(`${spec.agent} did not restore the saved model ${restoredModel}`)
    }
  }
  return buildAcpHandshakeLink({
    backend,
    kept,
    launch,
    started,
    options,
    restoredModel,
    takeover,
    fence: acquire.fence,
    now: (deps.now ?? Date.now)(),
    mintLinkId: deps.mintLinkId
  })
}

async function restoreReplacementModel(
  { launch, connection, options, signal }: Parameters<typeof completeAcpHandshakeLink>[0],
  backend: AcpConversationBackend,
  write: (key: 'model' | 'effort', value: string) => Promise<unknown>
): Promise<string | undefined> {
  const { model: pinnedModel, effort: pinnedEffort } = launch.intendedOptions ?? {}
  const raw = pinnedModel ?? backend.recordedModel?.(launch.resume?.cursor)
  const listed = raw ? options.read().models : []
  if (!raw || listed.length === 0) {
    return undefined
  }
  const intended =
    !pinnedModel && pinnedEffort && !listed.some((model) => model.id === raw)
      ? (backend.recordedModel?.(launch.resume?.cursor, pinnedEffort) ?? raw)
      : raw
  const split = launch.spec.dialect.listedSelection?.(
    { model: intended, ...(pinnedEffort ? { effort: pinnedEffort } : {}) },
    listed
  )
  const targetModel = split?.model ?? intended
  const targetEffort = split?.effort ?? pinnedEffort
  const entry = listed.find((model) => model.id === targetModel)
  const label =
    entry && targetEffort ? `${entry.label} (${targetEffort})` : (entry?.label ?? intended)
  const unavailable = (cause?: unknown) =>
    new AgentSessionStartFailure(
      cause ?? new Error(`${launch.spec.agent} could not use ${label}`),
      'never',
      agentSessionFailureFact('modelUnavailable', { detail: providerDiagnostic(label, 'log') })
    )
  if (
    !entry ||
    (targetEffort !== undefined &&
      entry.effortsKnown !== false &&
      entry.efforts.length > 0 &&
      !entry.efforts.some((effort) => effort.value === targetEffort))
  ) {
    throw unavailable()
  }
  const passthrough = (error: unknown) =>
    signal.aborted ||
    connection.exited ||
    connection.closed ||
    error instanceof AcpAuthRequiredError ||
    isAcpAuthenticateFailure(error)
  const apply = async (key: 'model' | 'effort', value: string) => {
    try {
      await write(key, value)
    } catch (error) {
      throw passthrough(error) ? error : unavailable(error)
    }
    if (options.read().current[key] !== value) {
      throw unavailable()
    }
  }
  if (options.read().current.model !== targetModel) {
    await apply('model', targetModel)
  }
  if (targetEffort !== undefined) {
    if (options.refusesEffort(targetEffort)) {
      throw unavailable()
    }
    if (options.offersEffort(targetEffort) && options.read().current.effort !== targetEffort) {
      await apply('effort', targetEffort)
    }
  }
  if (options.read().current.model !== targetModel) {
    throw unavailable()
  }
  return options.concreteModelId()
}

export function buildAcpHandshakeLink(input: {
  backend: AcpConversationBackend | undefined
  kept: boolean
  launch: Pick<
    AcpStructuredLaunch,
    'antigravityChatAuth' | 'mcpServers' | 'orcaMcpServerNames' | 'botScopedMcp' | 'resume' | 'spec'
  >
  started: AcpSessionStarted
  options: Pick<AcpStructuredOptions, 'concreteModelId'>
  restoredModel?: string
  takeover: Awaited<ReturnType<typeof acpReopenTakeover>> | null
  fence: number
  now: number
  mintLinkId?: () => string
}): { link: AgentSessionProviderHandleLink; resumeCursor: string | undefined } {
  const { backend, kept, launch, started, options, takeover, fence, now, mintLinkId } = input
  const recordedCursor =
    kept && !launch.resume?.cursor
      ? undefined
      : backend?.record(
          launch,
          started.response,
          !takeover ? launch.resume?.cursor : undefined,
          kept ? { kept: true, effectiveModel: options.concreteModelId() } : undefined
        )
  const resumeCursor = input.restoredModel
    ? (backend?.withModel?.(recordedCursor, input.restoredModel) ?? recordedCursor)
    : recordedCursor
  const link: AgentSessionProviderHandleLink = {
    linkId:
      mintLinkId?.() ??
      agentSessionProviderHandleLinkId(launch.spec.agent, fence, started.sessionId),
    handle: {
      transport: ACP_HANDLE_TRANSPORT,
      agent: launch.spec.agent,
      nativeId: started.sessionId,
      ...(resumeCursor ? { resumeCursor } : {})
    },
    origin: started.kind === 'new' ? 'created' : 'resumed',
    mintedAtFence: fence,
    observedAt: now,
    ...takeover
  }
  return { link, resumeCursor }
}

export function bindAcpResumeCursor(
  session: AcpResumeCursorSession,
  deps: Pick<AcpStructuredSessionAdapterDeps, 'persistResumePoint' | 'logger'>,
  resumeCursor: string | undefined
): void {
  session.resumeCursor = resumeCursor
  session.persistedResumeCursor = resumeCursor
  session.syncResumeCursor = () => syncAcpResumeCursor(session, deps)
}

/** Serializes mid-session `resumeCursor` updates; monotonic revision guards rollback on failure. */
export function syncAcpResumeCursor(
  session: Omit<AcpResumeCursorSession, 'syncResumeCursor'>,
  deps: Pick<AcpStructuredSessionAdapterDeps, 'persistResumePoint' | 'logger'>
): void {
  const persist = deps.persistResumePoint
  const withModel = session.spec.conversationBackend?.withModel
  const nativeId = session.lane?.translator.providerSessionId
  if (!persist || !withModel || !nativeId) {
    return
  }
  const nextCursor = withModel(session.resumeCursor, session.options.concreteModelId())
  if (!nextCursor) {
    return
  }
  const revision = (session.resumeCursorWriteRevision ?? 0) + 1
  session.resumeCursorWriteRevision = revision
  session.resumeCursor = nextCursor
  const previous = session.resumeCursorWrite ?? Promise.resolve()
  const task = previous
    .then(async () => {
      await persist({
        sessionId: session.sessionId,
        fence: session.fence,
        handle: {
          transport: ACP_HANDLE_TRANSPORT,
          agent: session.spec.agent,
          nativeId,
          resumeCursor: nextCursor
        }
      })
      session.persistedResumeCursor = nextCursor
    })
    .catch((error: unknown) => {
      if (session.resumeCursorWriteRevision === revision) {
        session.resumeCursor = session.persistedResumeCursor
      }
      deps.logger?.warn('ACP resume cursor update was not persisted', {
        scope: 'acp-resume-cursor',
        sessionId: session.sessionId,
        error
      })
    })
    .finally(() => {
      if (session.resumeCursorWrite === task) {
        session.resumeCursorWrite = undefined
      }
    })
  session.resumeCursorWrite = task
}

export async function drainAcpResumeCursorWrite(session: {
  resumeCursorWrite?: Promise<void>
}): Promise<void> {
  while (session.resumeCursorWrite) {
    const pending = session.resumeCursorWrite
    await pending
    if (session.resumeCursorWrite === pending) {
      break
    }
  }
}

export function trackAcpBackgroundWrite(
  pending: Set<Promise<void>>,
  write: Promise<void> | undefined
): void {
  if (!write) {
    return
  }
  const tracked: Promise<void> = write
    .catch(() => undefined)
    .finally(() => void pending.delete(tracked))
  pending.add(tracked)
}

export async function drainAcpPendingWrites(
  pending: ReadonlySet<Promise<void>>,
  sessions: ReadonlyMap<string, { resumeCursorWrite?: Promise<void> }>
): Promise<void> {
  for (;;) {
    const active = [...sessions.values()]
    const hasActiveWrites = active.some((session) => session.resumeCursorWrite !== undefined)
    if (pending.size === 0 && !hasActiveWrites) {
      return
    }
    await Promise.all([...pending, ...active.map((session) => drainAcpResumeCursorWrite(session))])
  }
}
