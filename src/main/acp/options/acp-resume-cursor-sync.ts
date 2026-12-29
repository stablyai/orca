import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { abortSignalReason } from '../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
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
import type { acpReopenTakeover } from '../session/start/acp-session-reopen-failure'
import { applyAcpConfiguredModel, restoreReplacementModel } from './acp-new-session-model'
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

export function assertAcpOpenModelList(
  spec: Pick<AcpStructuredLaunch['spec'], 'agent' | 'dialect'>,
  kept: boolean,
  options: Pick<AcpStructuredOptions, 'read'>,
  child: Pick<AcpStructuredChild, 'sessionId' | 'hasActiveWorkerDispatch'>
): void {
  if (!kept && spec.dialect.needsModelList && options.read().models.length === 0) {
    // A fresh agy usually lists them (#79101), and nobody resends to a group room or a worker.
    const replayOnce =
      spec.agent === 'antigravity' &&
      (isBotGroupMemberSession(child.sessionId) || child.hasActiveWorkerDispatch?.())
        ? 'acp-empty-model-list'
        : undefined
    throw new AgentSessionStartFailure(
      new Error(`${spec.agent} listed no models`),
      replayOnce ? 'safe' : 'never',
      agentSessionFailureFact('startFailed', {
        detail: spec.dialect.emptyModelListMessage
          ? providerDiagnostic(spec.dialect.emptyModelListMessage, 'person')
          : undefined
      }),
      replayOnce
    )
  }
}

export async function completeAcpHandshakeLink(
  input: {
    launch: AcpStructuredLaunch
    connection: AcpStructuredConnection
    options: AcpStructuredOptions
    child: Parameters<typeof assertAcpOpenModelList>[3]
    acquire: {
      fence: number
      startedFor?: string | undefined
      options?: Readonly<Record<string, string>>
    }
    deps: Pick<
      AcpStructuredSessionAdapterDeps,
      'optionWriteTimeoutMs' | 'now' | 'mintLinkId' | 'logger'
    >
    signal: AbortSignal
  },
  started: AcpSessionStarted,
  takeover: Parameters<typeof buildAcpHandshakeLink>[0]['takeover']
): Promise<ReturnType<typeof buildAcpHandshakeLink>> {
  const { launch, connection, options, child, acquire, deps, signal } = input
  const { spec } = launch
  const backend = spec.conversationBackend
  const kept = Boolean(connection.kept)
  if (started.kind === 'new' && launch.launchModel) {
    options.adoptLaunchModel(launch.launchModel)
  }
  assertAcpOpenModelList(spec, kept, options, child)
  const bound = {
    agent: spec.agent,
    timeoutMs: deps.optionWriteTimeoutMs ?? ACP_OPTION_WRITE_TIMEOUT_MS,
    signal
  }
  const write = (key: 'model' | 'effort', value: string) =>
    applyAcpSessionOption({ spec, connection, options }, { key, value }, bound)
  const offered = !kept
    ? started.kind === 'new'
      ? ((takeover ? await restoreReplacementModel(input, backend, write) : undefined) ??
        (await applyAcpConfiguredModel(input, started.response.models?.availableModels, bound)))
      : backend?.offeredResumeModel?.(launch.resume?.cursor, started.response)
    : undefined
  let restoredModel = offered
  if (started.kind !== 'new' && offered) {
    if (!options.runningModelId(offered)) {
      await write('model', offered)
    }
    restoredModel = options.runningModelId(offered)
    if (!restoredModel) {
      throw new Error(`${spec.agent} did not restore the saved model ${offered}`)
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

export function buildAcpHandshakeLink(input: {
  backend: AcpConversationBackend | undefined
  kept: boolean
  launch: Pick<
    AcpStructuredLaunch,
    | 'antigravityChatAuth'
    | 'mcpServers'
    | 'orcaMcpServerNames'
    | 'botScopedMcp'
    | 'hostMcpConfigAbsent'
    | 'resume'
    | 'spec'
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

export async function drainAcpResumeCursorWrite(
  session: { resumeCursorWrite?: Promise<void> },
  signal?: AbortSignal
): Promise<void> {
  if (!signal) {
    while (session.resumeCursorWrite) {
      const pending = session.resumeCursorWrite
      await pending
      if (session.resumeCursorWrite === pending) {
        break
      }
    }
    return
  }
  signal.throwIfAborted()
  if (!session.resumeCursorWrite) {
    return
  }
  let onAbort = (): void => {}
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortSignalReason(signal))
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    while (session.resumeCursorWrite) {
      const pending: Promise<void> = session.resumeCursorWrite
      await Promise.race([pending, aborted])
      signal.throwIfAborted()
      if (session.resumeCursorWrite === pending) {
        break
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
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
