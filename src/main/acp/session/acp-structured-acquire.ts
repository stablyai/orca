// Publish and track the child before handshaking so startup cancellation can reach it.

import { initializeAcpStructuredSession } from './start/acp-structured-handshake'
import { acpLaunchAccountProof } from './start/acp-launch-account-proof'
import { acpLocalPidProbe } from './acp-structured-location-support'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import { providerSpawnedProcessIdentity } from '../../provider-process/provider-spawned-process-identity'
import { restartKeptAccount, spawnAcpStructuredConnection } from './start/acp-structured-spawn'
import * as childState from './children/acp-structured-child'
import type { AcpSessionEvent } from '../protocol/acp-session-events'
import { keptAcpStartTime } from '../process/acp-kept-agent'
import { carryOnKeptAcpAgent } from './start/acp-kept-turn'
import { acpAgentName } from './acp-structured-agent-definitions'
import { AcpStructuredLane } from '../journal/acp-structured-lane'
import { acpLaneChildWorkDelivery } from '../journal/acp-lane-child-work-delivery'
import { captureAcpMcpApp } from '../mcp-apps/acp-mcp-apps'
import { writeMcpAppRow } from '../../native-chat/mcp-apps/mcp-app-row-write'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { NO_ACP_CHILD_STOPS } from '../turns/acp-structured-child-stop'
import { prepareAcpStructuredLaunch } from '../launch/acp-structured-launch-preparation'
import { AcpSessionLaneSlot } from './acp-session-lane-slot'
import { notifyAcpAuthObserved } from '../launch/acp-launch-invocation'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { disposeAcpPermissionMode } from '../options/acp-deferred-permission-mode'
import { AcpStructuredPrompts } from '../requests/acp-structured-prompts'
import { acpToolFreeRun, stopAtToolWork } from './acp-tool-free-run'
import {
  reportAcpReadySessionUpdate,
  routeAcpSessionEvent
} from '../timeline/acp-session-event-routing'
import { AcpSessionTitleTracker } from '../timeline/acp-session-title'
import type { AcpStructuredSessionAdapterDeps } from './acp-structured-session-adapter-deps'
import type { AcpStructuredTurnsDeps } from '../turns/acp-turn-dispatch-contract'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpSharedServerPool } from '../shared-server/acp-shared-server-pool'

export async function acquireAcpStructuredSession(input: {
  acquire: StructuredAgentSessionAcquireInput
  deps: AcpStructuredSessionAdapterDeps
  generation: string
  sharedServers?: AcpSharedServerPool
  /** Checked until spawn; afterward `track` gives cancellation the connection. */
  abandoned: () => boolean
  track: Parameters<typeof spawnAcpStructuredConnection>[0]['track']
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
  const slot = new AcpSessionLaneSlot()
  const options = new AcpStructuredOptions(spec.dialect)
  const titleTracker = new AcpSessionTitleTracker()
  const prompts = new AcpStructuredPrompts(
    () => slot.lane,
    () => childState.isAcpReadySession(session) && session.turns?.acceptsRequests === true
  )
  const whenLane = (deliver: () => void): void => slot.whenReady(deliver)
  const {
    connection,
    launch: spawnedLaunch,
    relayed,
    sharedTools,
    launchPermission,
    releaseSpawnWindow
  } = await spawnAcpStructuredConnection({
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
    track: input.track,
    ...(input.sharedServers ? { sharedServers: input.sharedServers } : {})
  })
  stopAtToolWork(launch, connection, (reason) => input.interrupt(sessionId, reason))
  connection.subscribe((event: AcpSessionEvent) =>
    whenLane(() => {
      const update = event.kind === 'known' ? event.notification : event.raw
      relayed?.turns.observeSessionUpdate(update)
      let steeringChanged = false
      let live = false
      if (slot.lane) {
        if (slot.reattaching) {
          slot.history?.keep('session/update', update)
        }
        steeringChanged = routeAcpSessionEvent(
          {
            lane: slot.lane,
            options,
            permissionModes: session?.permissionModes,
            connection,
            turns: session?.turns
          },
          event,
          now(),
          slot.reattaching
        )
        if (event.kind === 'known') {
          const isReplay = slot.observeUpdate(event.notification)
          const providerSessionId = slot.lane.translator.providerSessionId
          if (!session?.ended && event.notification.sessionId === providerSessionId) {
            live = childState.isAcpReadySession(session) && !slot.reattaching && !isReplay
            titleTracker.observeUpdate({
              sessionId,
              providerSessionId,
              update: event.notification.update,
              live,
              resumed: session?.resumed === true,
              requestedRename: session?.turns?.requestedRename(options.readCommands()) ?? null,
              providerTitle: deps.providerTitle,
              onTitleChanged: deps.onTitleChanged
            })
          }
        } else {
          const isReplay =
            '_meta' in event.raw &&
            typeof event.raw._meta === 'object' &&
            event.raw._meta !== null &&
            'isReplay' in event.raw._meta &&
            event.raw._meta.isReplay === true
          slot.observeChildUpdate(event.raw.update, isReplay)
        }
        if (
          event.kind === 'known' &&
          event.notification.update.sessionUpdate === 'available_commands_update'
        ) {
          events?.publish({ activity: false })
        }
      }
      if (childState.isAcpReadySession(session) && !session.ended && event.kind === 'known') {
        reportAcpReadySessionUpdate(
          session,
          event.notification.update,
          deps.onEvent,
          steeringChanged,
          live
        )
      }
    })
  )
  // A shared server outlives one chat, so use startTime 0 (no live OS process matches it) to prevent
  // single-chat recovery from signalling the shared server's PID.
  const identity = providerSpawnedProcessIdentity(
    acquire,
    `${spec.agent} ACP agent`,
    connection.shared ? async () => 0 : keptAcpStartTime(relayed, deps.readProcessStartTime)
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
      ...((relayed?.child.relayId ?? connection.relayId)
        ? { requestGeneration: `relay:${relayed?.child.relayId ?? connection.relayId}` }
        : {}),
      onAgentTurnEnded: relayed?.turns.agentTurnEnded ?? connection.onAgentTurnEnded,
      onSessionLost: (error) => {
        if (session && !childState.acpKeepsSessionAfterLoss(session, error)) {
          input.onConnectionLost(session, error)
        }
      },
      providerSessionId,
      dialect: spec.dialect,
      probeLocalPid: acpLocalPidProbe(spec.dialect, acquire.launch?.location),
      workingContextWindow: spec.dialect.workingContextWindow?.(
        spawnedLaunch,
        options.currentModel
      ),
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
    lane.translator.ownership.tools.setMcpAppCapture((capture) => {
      const child = session
      const journalSink = events
      if (!child || !journalSink) {
        return
      }
      void captureAcpMcpApp(child, capture.app)
        .then((mcpApp) => {
          if (!mcpApp) {
            return
          }
          writeMcpAppRow(
            journalSink,
            lane.mcpAppRowIdentity(capture.toolCallId, capture.thread),
            { ...capture.body, mcpApp },
            {
              turnScope:
                capture.turn === undefined
                  ? AGENT_JOURNAL_THREAD_SCOPE
                  : { kind: 'turn', turnItemId: lane.turnItemId(capture.turn) }
            }
          )
        })
        .catch(() => {})
    })
    slot.open({
      setActivity: acquire.launch?.location.wslDistro ? undefined : sink.setActivity,
      pid: connection.pid,
      launch: spawnedLaunch,
      lane,
      providerSessionId,
      attaching,
      reopening,
      carriedChildIds: connection.kept?.openWork('subagent'),
      now,
      onChildNotification: () => session?.turns?.syncQueueBoundary(),
      onReplayOverflow: () =>
        logger.warn(`${agentName} chat did not catch up on turns made outside it`, {
          scope: 'acp-history-catch-up',
          sessionId,
          reason: 'replay-too-large'
        })
    })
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
    ...childState.acpSpawnedChildFields(spawnedLaunch, connection.kept),
    orcaCliCommand: spawnedLaunch.env.ORCA_CLI_COMMAND,
    windowsPathext: childState.readWindowsPathext(spawnedLaunch.env),
    hasActiveWorkerDispatch: () => deps.hasActiveWorkerDispatch?.(sessionId) === true,
    ...launchPermission,
    mcpServers: spawnedLaunch.mcpServers,
    connection,
    lane: null,
    turns: null,
    options,
    prompts,
    helperBackgroundCommand: () => slot.helperBackgroundCommand(),
    closeRequested: false,
    failureClose: null,
    journalClosed: null,
    ended: false,
    exitObservedAt: null,
    releaseSpawnWindow,
    open: (signal, openOptions) => {
      const authSnapshot = spawnedLaunch.authSnapshot ?? spec.captureAuthSnapshot?.(spawnedLaunch)
      const observedLaunch = authSnapshot ? { ...spawnedLaunch, authSnapshot } : spawnedLaunch
      return (
        initializeAcpStructuredSession({
          acquire: run,
          signal,
          allowAutoFallback: openOptions?.allowAutoFallback,
          onStartingMcpServers: openOptions?.onStartingMcpServers,
          deps,
          generation,
          launch: observedLaunch,
          connection,
          options,
          prompts,
          child,
          abandoned: () => signal.aborted,
          lanes: {
            create: makeLane,
            clear: () => slot.clear(),
            finishLoad: () => slot.finishLoad(),
            setReadingPaused: (paused) => slot.setReadingPaused(paused)
          },
          onSettled: input.onSettled,
          onSessionLost: (error) => input.onConnectionLost(child, error),
          poisoned: input.poisoned,
          onCancelTimeout: (reason) => input.recycleAfterCancelTimeout(sessionId, reason)
        })
          .catch((error: unknown) => {
            if (childState.acpStartupFailure(child, error)) {
              notifyAcpAuthObserved(spec, false, observedLaunch, authSnapshot)
            }
            throw error
          })
          // Before the first turn, so no tool of this session runs without its identity.
          .then((opened) => sharedTools?.publishFor(opened) ?? opened)
          .then((opened) => carryOnKeptAcpAgent(opened, child, deps, signal))
      )
    },
    dispose: () => {
      disposeAcpPermissionMode(child)
      child.historyCatchUp?.abort()
      slot.dispose()
    }
  }
  session = child
  childState.assertAcpStartingSession(child, input.abandoned)
  const launchAccount = acpLaunchAccountProof(
    spawnedLaunch,
    connection.kept,
    relayed?.keptAccountKey
  )
  const acquisition = { process, acquisitionGeneration: generation, launchAccount }
  return {
    acquisition: { ...acquisition, ...restartKeptAccount(acquire, relayed) },
    session: child
  }
}
