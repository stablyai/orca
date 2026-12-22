import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { providerSpawnedProcessIdentity } from '../../../provider-process/provider-spawned-process-identity'
import type { AgentSessionProcessIdentity } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  createStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { providerTimelineSink } from '../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { spawnZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  agentSessionStartFailure,
  type AgentSessionStartAnswer,
  type AgentSessionStartFailure
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { ZcodeAppServerRequestError } from '../../app-server/zcode-app-server-errors'
import { ZcodeStructuredSession } from './zcode-structured-session'
import type { ZcodeSendSettlement } from '../turns/zcode-structured-turns'
import type {
  ZcodeStructuredLaunch,
  ZcodeStructuredSessionAdapterDeps
} from './zcode-structured-session-state'

export type ZcodeStartedChild = {
  session: ZcodeStructuredSession
  process: AgentProcessIdentity
  generation: string
}

export async function startZcodeStructuredSession(input: {
  acquire: StructuredAgentSessionAcquireInput
  deps: ZcodeStructuredSessionAdapterDeps
  launch: ZcodeStructuredLaunch
  generation: string
  events: StructuredAgentSessionEventSink | undefined
  forceClose: (sessionId: string, reason: string) => void
  /** A cleanup whose exit proof failed; release and shutdown keep reaping the retained child. */
  retainFailedStart: (sessionId: string, session: ZcodeStructuredSession) => void
  onSettled: (settlement: ZcodeSendSettlement) => void
  /** The adapter's start-failure registry, so a dead child's open answers with its verdict. */
  recordStartFailure: (failure: AgentSessionStartFailure) => void
}): Promise<ZcodeStartedChild> {
  const { acquire, deps, events } = input
  const logger = deps.logger ?? createStructuredAgentSessionLogger()
  const sink = events ? providerTimelineSink(events) : null
  if (!sink) {
    throw new AgentSessionPreSpawnError(new Error('zcode chats need a journal sink'))
  }
  const child = await spawnWiredChild(input, logger, input.launch)
  const process = await child.process.catch(async (error: unknown) => {
    const proven = await child.connection.close().catch(() => false)
    if (!proven) {
      input.retainFailedStart(acquire.identity.sessionId, child.session)
    }
    throw error
  })
  return {
    session: child.session,
    process,
    generation: input.generation
  }
}

type WiredChild = {
  connection: ZcodeAppServerConnection
  session: ZcodeStructuredSession
  process: Promise<AgentProcessIdentity>
}

type AgentProcessIdentity = AgentSessionProcessIdentity

async function spawnWiredChild(
  input: {
    acquire: StructuredAgentSessionAcquireInput
    deps: ZcodeStructuredSessionAdapterDeps
    launch: ZcodeStructuredLaunch
    generation: string
    events: StructuredAgentSessionEventSink | undefined
    forceClose: (sessionId: string, reason: string) => void
    onSettled: (settlement: ZcodeSendSettlement) => void
    recordStartFailure: (failure: AgentSessionStartFailure) => void
  },
  logger: StructuredAgentSessionLogger,
  launch: ZcodeStructuredLaunch
): Promise<WiredChild> {
  const { acquire, deps, events } = input
  const identity = providerSpawnedProcessIdentity(
    acquire,
    'zcode app-server',
    deps.readProcessStartTime
  )
  // Preserve bootstrap questions that arrive before the session owns the child.
  const earlyNotifications: { method: string; params: unknown }[] = []
  const earlyServerRequests: { method: string; params: unknown; id: number | string }[] = []
  let routes: {
    notification: (method: string, params: unknown) => void
    serverRequest: (method: string, params: unknown, id: number | string) => void
  } = {
    notification: (method, params) => {
      earlyNotifications.push({ method, params })
    },
    serverRequest: (method, params, id) => {
      earlyServerRequests.push({ method, params, id })
    }
  }
  let child: WiredChild | null = null
  const connection = await spawnZcodeAppServerConnection(
    {
      command: launch.command,
      args: launch.args,
      cwd: launch.cwd,
      env: launch.env,
      envToDelete: launch.envToDelete
    },
    {
      onNotification: (method, params) => routes.notification(method, params),
      onServerRequest: (request) =>
        routes.serverRequest(request.method, request.params, request.id),
      onUnhandledFrame: (kind) => {
        logger.warn('zcode app-server sent an unreadable frame', {
          scope: 'zcode-frame-unhandled',
          kind
        })
      },
      onSpawned: (pid) => identity.onSpawned(pid),
      onExit: (error) => {
        const session = child?.session
        session?.markEnded(deps.now?.() ?? Date.now())
        // A child that died on its own before open answers for the start with its verdict.
        if (!session?.closeRequested) {
          input.recordStartFailure(zcodeStartFailure(error))
        }
        deps.onEvent?.({
          type: 'ended',
          sessionId: acquire.identity.sessionId,
          fence: acquire.fence,
          acquisitionGeneration: input.generation,
          reason: error.message,
          cause: session?.closeRequested ? 'requested-close' : 'unexpected-exit',
          failure: agentSessionFailureFact('providerExited'),
          observedAt: deps.now?.() ?? Date.now()
        })
      }
    }
  )
  const session = new ZcodeStructuredSession(
    connection,
    {
      acquire,
      generation: input.generation,
      launch,
      logger,
      now: deps.now ?? Date.now,
      requestTimeoutMs: deps.requestTimeoutMs ?? null,
      onEvent: (event) => deps.onEvent?.(event),
      resumeSessionId: launch.resumeSessionId,
      forceClose: input.forceClose,
      onSettled: input.onSettled
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: zcode app-server frames and provider responses own these payload shapes.
    events as StructuredAgentSessionEventSink
  )
  routes = {
    notification: (method, params) => session.onNotification(method, params),
    serverRequest: (method, params, id) => {
      session.onServerRequest(method, params, id)
    }
  }
  child = { connection, session, process: identity.read(connection.pid) }
  // Live frames route straight from here; anything buffered before this line replays in order.
  for (const frame of earlyNotifications.splice(0)) {
    routes.notification(frame.method, frame.params)
  }
  for (const request of earlyServerRequests.splice(0)) {
    routes.serverRequest(request.method, request.params, request.id)
  }
  return child
}

/** zcode's own request refusals are final answers; exits are reported separately. */
export const zcodeStartAnswer: AgentSessionStartAnswer = (cause) =>
  cause instanceof ZcodeAppServerRequestError ? 'final' : undefined

/**
 * The start's verdict: zcode's own request refusals are final, everything else stays retryable,
 * and a process exit words the start as the agent's failure to boot.
 */
export function zcodeStartFailure(error: unknown, exited = false): AgentSessionStartFailure {
  return agentSessionStartFailure(error, zcodeStartAnswer, exited)
}
