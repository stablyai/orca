import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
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
import { applyAcpSessionOption } from './acp-session-option-write'
import type { AcpStructuredOptions } from './acp-structured-options'
import {
  judgeReplacementSelection,
  readBackReplacementSelection
} from './acp-replacement-selection-judge'
import { acpIsBackendReplacementReason } from '../session/start/acp-session-reopen-failure'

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
  const replacementModel = await restoreReplacementSelection(input, started, takeover)
  const restoredModel =
    !kept && started.kind !== 'new'
      ? backend?.offeredResumeModel?.(launch.resume?.cursor, started.response)
      : undefined
  if (restoredModel && options.concreteModelId() !== restoredModel) {
    await applyAcpSessionOption(
      { spec, connection, options },
      { key: 'model', value: restoredModel },
      {
        agent: spec.agent,
        timeoutMs: deps.optionWriteTimeoutMs ?? ACP_OPTION_WRITE_TIMEOUT_MS,
        signal
      }
    )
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
    restoredModel: restoredModel ?? replacementModel,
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
    'antigravityChatAuth' | 'mcpServers' | 'orcaMcpServerNames' | 'botScopedMcp' | 'resume' | 'spec'
  >
  started: AcpSessionStarted
  options: Pick<AcpStructuredOptions, 'concreteModelId' | 'intendedModel'>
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
  const modelledCursor = input.restoredModel
    ? (backend?.withModel?.(recordedCursor, input.restoredModel) ?? recordedCursor)
    : recordedCursor
  // A replacement records afresh, so the model a paused chat still owes is written again.
  const resumeCursor = options.intendedModel
    ? (backend?.withIntendedModel?.(modelledCursor, options.intendedModel) ?? modelledCursor)
    : modelledCursor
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

/**
 * A start that replaced the backend writes back the model the chat ran on when the new backend lists
 * it, so the chat does not begin on the new default; a cursor's owed model carries across restarts.
 * Never throws: each send judges again and pauses or names what runs (acp-replacement-selection).
 */
async function restoreReplacementSelection(
  input: Parameters<typeof completeAcpHandshakeLink>[0],
  started: AcpSessionStarted,
  takeover: Parameters<typeof buildAcpHandshakeLink>[0]['takeover']
): Promise<string | undefined> {
  const { launch, connection, options, deps, signal } = input
  const { spec } = launch
  const recorded = spec.conversationBackend?.recordedSelection?.(launch.resume?.cursor) ?? {}
  // Any takeover at this start whose resolved reason is sign-in class: a sign-in change's own, or one
  // that doesn't set the reason (the MCP migration, restore-failed, restore-failed-catch-up) over a
  // chain whose newest drop-unlisted reason is a sign-in change's (acpResolveReplacementReason).
  const replacing =
    started.kind === 'new' &&
    takeover !== null &&
    acpIsBackendReplacementReason(options.replacementReason)
  if (recorded.intended) {
    options.intendedModel = recorded.intended
  }
  options.replacementIntent =
    recorded.intended ?? (replacing && recorded.model ? { model: recorded.model } : undefined)
  options.replacementNotice = replacing || recorded.intended !== undefined
  const intent = options.replacementIntent
  if (!replacing || !intent) {
    return undefined
  }
  // Owed until a confirmed send: this start's cursor keeps it, so a restart before then still asks.
  options.intendedModel = intent
  const judged = judgeReplacementSelection(intent, options.read().models, spec.dialect.levelModelId)
  if (judged.kind !== 'apply') {
    return undefined
  }
  const bound = {
    agent: spec.agent,
    timeoutMs: deps.optionWriteTimeoutMs ?? ACP_OPTION_WRITE_TIMEOUT_MS,
    signal
  }
  try {
    await applyAcpSessionOption(
      { spec, connection, options },
      { key: 'model', value: judged.model },
      bound
    )
    if (judged.effort) {
      await applyAcpSessionOption(
        { spec, connection, options },
        { key: 'effort', value: judged.effort },
        bound
      )
    }
  } catch {
    return undefined
  }
  const written = { model: judged.model, ...(judged.effort ? { effort: judged.effort } : {}) }
  return readBackReplacementSelection(written, options.read().current, spec.dialect.levelModelId)
    .kind === 'confirmed'
    ? options.concreteModelId()
    : undefined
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
  const modelled = withModel(session.resumeCursor, session.options.concreteModelId())
  const { intendedModel } = session.options
  const intended =
    intendedModel === undefined
      ? undefined
      : session.spec.conversationBackend?.withIntendedModel?.(
          modelled ?? session.resumeCursor,
          intendedModel
        )
  const nextCursor = intended ?? modelled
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
