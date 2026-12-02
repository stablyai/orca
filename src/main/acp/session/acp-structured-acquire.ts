// Publish and track the child before handshaking so startup cancellation can reach it.

import { initializeAcpStructuredSession } from './start/acp-structured-handshake'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import { providerSpawnedProcessIdentity } from '../../provider-process/provider-spawned-process-identity'
import { spawnAcpStructuredConnection } from './start/acp-structured-spawn'
import * as childState from './children/acp-structured-child'
import type { AcpSessionEvent } from '../protocol/acp-session-events'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { keptAcpStartTime } from '../process/acp-kept-agent'
import { carryOnKeptAcpAgent } from './start/acp-kept-turn'
import { acpAgentName } from './acp-structured-agent-definitions'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { acpLaneChildWorkDelivery } from '../journal/acp-lane-child-work-delivery'
import { NO_ACP_CHILD_STOPS } from '../turns/acp-structured-child-stop'
import { prepareAcpStructuredLaunch } from '../launch/acp-structured-launch-preparation'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { readAcpModelWindowCatalog } from '../options/acp-model-window-catalog'
import { disposeAcpPermissionMode } from '../options/acp-deferred-permission-mode'
import { AcpStructuredPrompts } from '../requests/acp-structured-prompts'
import { acpToolFreeRun, stopAtToolWork } from './acp-tool-free-run'
import { AcpLoadHistory } from '../history/acp-history-replay'
import {
  reportAcpReadySessionUpdate,
  routeAcpSessionEvent
} from '../timeline/acp-session-event-routing'
import type { AcpStructuredSessionAdapterDeps } from './acp-structured-session-adapter-deps'
import type { AcpStructuredTurnsDeps } from '../turns/acp-turn-dispatch-contract'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'

export async function acquireAcpStructuredSession(input: {
  acquire: StructuredAgentSessionAcquireInput
  deps: AcpStructuredSessionAdapterDeps
  generation: string
  /** Checked until spawn; afterward `track` gives cancellation the connection. */
  abandoned: () => boolean
  track: (
    connection: AcpStructuredConnection,
    launch: AcpStructuredLaunch,
    release?: () => void
  ) => void
  onExit: (session: childState.AcpStructuredChild | null) => void
  /** Protocol loss may precede process exit; null means startup has not produced a session. */
  onConnectionLost: (session: childState.AcpStructuredChild | null, error: Error) => void
  poisoned?: { has: (id: string) => boolean; clear: (id: string) => void }
  onSettled: AcpStructuredTurnsDeps['settle']
  forceClose: (sessionId: string, reason: string) => void
  /** Like `forceClose`, and its running turn ends interrupted at once. */
  interrupt: (sessionId: string, reason: string) => void
  recycleAfterCancelTimeout: (sessionId: string, reason: string) => void
}): Promise<{
  acquisition: AgentSessionAcquisition
  session: childState.AcpStructuredChild
}> {
  const { acquire, deps, generation } = input
  const agentName = acpAgentName(deps.spec.agent)
  const logger = deps.logger ?? createStructuredAgentSessionLogger()
  const sessionId = acquire.identity.sessionId
  const now = deps.now ?? Date.now
  const events = acquire.events
  const sink = events ? providerTimelineSink(events) : null
  if (!sink) {
    throw new AgentSessionPreSpawnError(new Error(`${deps.spec.agent} chats need a journal sink`))
  }
  const closedBeforeSpawn = () => {
    if (input.abandoned()) {
      throw new AgentSessionPreSpawnError(new Error(`${agentName} was closed before it started`))
    }
  }
  closedBeforeSpawn()
  const prepared = await prepareAcpStructuredLaunch(deps, input.acquire, closedBeforeSpawn)
  const { launch, acquire: run } = acpToolFreeRun(prepared, input.acquire)
  // The chat's account home pins its backend.
  const { spec } = launch
  let session: childState.AcpStructuredChild | null = null
  // Use a slot so closure writes do not conflict with control-flow narrowing.
  const slot: {
    lane: AcpStructuredLane | null
    reattaching: boolean
    history: AcpLoadHistory | null
  } = { lane: null, reattaching: false, history: null }
  const options = new AcpStructuredOptions(spec.dialect)
  // The account's own catalog states each model's window before the first send.
  options.adoptModelWindows(
    await readAcpModelWindowCatalog({
      agent: spec.agent,
      env: launch.env,
      directory: launch.cwd
    })
  )
  const prompts = new AcpStructuredPrompts(
    () => slot.lane,
    () => childState.isAcpReadySession(session) && session.turns?.acceptsRequests === true
  )
  const early: (() => void)[] = []
  const whenLane = (deliver: () => void): void => {
    if (slot.lane) {
      deliver()
    } else if (early.length < 2_048) {
      // Frames before the lane exists, bounded.
      early.push(deliver)
    }
  }
  const { connection, relayed, sharedTools, launchPermission, releaseSpawnWindow } =
    await spawnAcpStructuredConnection({
      deps,
      acquire,
      run,
      launch,
      sessionId,
      now,
      abandoned: input.abandoned,
      closedBeforeSpawn,
      slot,
      whenLane,
      options,
      prompts,
      getSession: () => session,
      onConnectionLost: input.onConnectionLost,
      onExit: input.onExit,
      track: input.track
    })
  stopAtToolWork(launch, connection, (reason) => input.interrupt(sessionId, reason))
  connection.subscribe((event: AcpSessionEvent) =>
    whenLane(() => {
      const update = event.kind === 'known' ? event.notification : event.raw
      relayed?.turns.observeSessionUpdate(update)
      if (slot.lane) {
        if (slot.reattaching) {
          slot.history?.keep('session/update', update)
        }
        routeAcpSessionEvent({ lane: slot.lane, options }, event, now(), slot.reattaching)
        if (
          event.kind === 'known' &&
          event.notification.update.sessionUpdate === 'available_commands_update'
        ) {
          events?.publish()
        }
      }
      if (childState.isAcpReadySession(session) && !session.ended && event.kind === 'known') {
        reportAcpReadySessionUpdate(session, event.notification.update, deps.onEvent)
      }
    })
  )
  const identity = providerSpawnedProcessIdentity(
    acquire,
    `${spec.agent} ACP agent`,
    keptAcpStartTime(relayed, deps.readProcessStartTime)
  )
  // Begin the attach window before replaying queued frames.
  // A kept agent replays no history: what it sends is live, even before its chat finished opening.
  const makeLane = (providerSessionId: string, reopening = false): AcpStructuredLane => {
    const attaching = reopening && !connection.kept
    const lane = new AcpStructuredLane({
      sink,
      sessionId,
      agent: spec.agent,
      agentName,
      generation,
      ...(relayed ? { requestGeneration: `relay:${relayed.child.relayId}` } : {}),
      onAgentTurnEnded: relayed?.turns.agentTurnEnded,
      providerSessionId,
      dialect: spec.dialect,
      now,
      childStops: () => session?.childStops ?? NO_ACP_CHILD_STOPS,
      ...acpLaneChildWorkDelivery(deps, sessionId, events),
      logger,
      onInputAccepted: (clientMessageId) =>
        void (childState.isAcpReadySession(session) && session.turns.accept(clientMessageId)),
      onFailed: (reason) =>
        input.forceClose(
          sessionId,
          `Orca stopped ${agentName} after its chat journal refused a write (${reason})`
        )
    })
    slot.lane = lane
    slot.reattaching = attaching
    // What the agent replays is kept for catch-up, never written as it arrives.
    slot.history =
      attaching && spec.historyCatchUp
        ? new AcpLoadHistory(providerSessionId, () =>
            logger.warn(`${agentName} chat did not catch up on turns made outside it`, {
              scope: 'acp-history-catch-up',
              sessionId,
              reason: 'replay-too-large'
            })
          )
        : null
    if (attaching) {
      lane.translator.beginLoad()
    }
    early.splice(0).forEach((deliver) => deliver())
    return lane
  }
  await connection.spawned
  const pid = connection.pid
  if (pid === undefined) {
    throw new AgentSessionPreSpawnError(
      new Error(connection.stderrTail() || `${launch.command} could not be started`)
    )
  }
  await identity.onSpawned(pid)
  const process = await identity.read(pid)
  const child: childState.AcpStructuredChild = {
    events,
    sessionId,
    fence: acquire.fence,
    acquisitionGeneration: generation,
    spec,
    cwd: launch.cwd,
    ...launchPermission,
    connection,
    lane: null,
    turns: null,
    options,
    prompts,
    closeRequested: false,
    failureClose: null,
    journalClosed: null,
    ended: false,
    exitObservedAt: null,
    releaseSpawnWindow,
    open: (signal) =>
      initializeAcpStructuredSession({
        acquire: run,
        signal,
        deps,
        generation,
        launch,
        connection,
        options,
        prompts,
        child,
        abandoned: () => signal.aborted,
        lanes: {
          create: makeLane,
          clear: () => {
            slot.lane = null
            slot.history = null
          },
          finishLoad: () => {
            slot.reattaching = false
            const replayed = slot.history?.frames() ?? null
            slot.history = null
            return replayed
          }
        },
        onSettled: input.onSettled,
        onSessionLost: (error) => input.onConnectionLost(child, error),
        poisoned: input.poisoned,
        onCancelTimeout: (reason) => input.recycleAfterCancelTimeout(sessionId, reason)
      })
        .catch((error: unknown) => {
          if (childState.acpStartupFailure(child, error)) {
            spec.onAuthObserved?.(false, launch)
          }
          throw error
        })
        // Before the first turn, so no tool of this session runs without its identity.
        .then((opened) => sharedTools?.publishFor(opened) ?? opened)
        .then((opened) => carryOnKeptAcpAgent(opened, child, deps, signal)),
    dispose: () => {
      disposeAcpPermissionMode(child)
      child.historyCatchUp?.abort()
      slot.lane?.dispose()
      early.length = 0
    }
  }
  session = child
  childState.assertAcpStartingSession(child, input.abandoned)
  return {
    acquisition: {
      process,
      acquisitionGeneration: generation,
      // The chat keeps the home this launch moved it to.
      ...(launch.launchedAccountHome ? { movedAccountHome: launch.launchedAccountHome } : {})
    },
    session: child
  }
}
