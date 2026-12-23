import type { AcpSessionEvent } from '../protocol/acp-session-events'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { absorbsAcpModelCommandOutput } from '../turns/acp-model-command'
import { listsEveryAcpModel } from '../options/acp-model-menu'
import { noteAcpDeferredPermissionActivity } from '../options/acp-deferred-permission-mode'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { asReattachHistory } from '../history/acp-reattach-history'
import { followAcpSilentTurn } from './acp-silent-turn'

const STREAMING_UPDATES = new Set<SessionUpdate['sessionUpdate']>([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update'
])

export function reportAcpOptions(
  session: Pick<
    AcpStructuredSession,
    'sessionId' | 'fence' | 'acquisitionGeneration' | 'options' | 'permissionModes'
  >,
  onEvent: AcpStructuredSessionAdapterDeps['onEvent'],
  steering: 'inject' | 'queue' | undefined = session.options.dialect.steerCommand
    ? session.options.hasSteerCommand
      ? 'inject'
      : 'queue'
    : undefined,
  listing?: ReturnType<AcpStructuredSession['options']['modelListing']['start']>
): void {
  onEvent?.({
    type: 'options-reported',
    sessionId: session.sessionId,
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    reportedOptions: session.options.observedCurrent(session.permissionModes),
    ...(steering ? { steering } : {}),
    ...(listsEveryAcpModel(session.options)
      ? { catalogListing: listing ?? session.options.modelListing.update() }
      : {})
  })
}

/** Hints deferred permission retries and reports observed option updates for a ready session. */
export function reportAcpReadySessionUpdate(
  session: AcpStructuredSession,
  update: SessionUpdate,
  onEvent: AcpStructuredSessionAdapterDeps['onEvent'],
  steeringChanged = false
): void {
  if (update.sessionUpdate === 'usage_update' || reportsAcpOptions(update)) {
    noteAcpDeferredPermissionActivity(session, 'settled')
  } else if (STREAMING_UPDATES.has(update.sessionUpdate)) {
    noteAcpDeferredPermissionActivity(session, 'streaming')
  }
  if (reportsAcpOptions(update) || steeringChanged) {
    reportAcpOptions(session, onEvent)
  }
  const { silentTurnRunning, agentPhase } = session.options.dialect
  if (silentTurnRunning && agentPhase?.(update) === 'ended') {
    void followAcpSilentTurn(session, silentTurnRunning)
  }
}

/** Tells the chat its agent steers, answered after the open. */
export function reportAcpSteeringConfirmed(
  session: Parameters<typeof reportAcpOptions>[0],
  onEvent: AcpStructuredSessionAdapterDeps['onEvent']
): void {
  reportAcpOptions(session, onEvent, 'inject')
}

/** Publishes updated per-model effort menus after a live model switch on model-specific ACP agents. */
export function reportAcpModelOptionSwitch(
  session: Parameters<typeof reportAcpOptions>[0],
  onEvent: AcpStructuredSessionAdapterDeps['onEvent']
): void {
  if (session.options.dialect.effortChangesModel || session.options.dialect.probesModelEfforts) {
    reportAcpOptions(session, onEvent)
  }
}

/** Updates that change the session's options, each of which reports them to the chat. */
export function reportsAcpOptions(update: SessionUpdate): boolean {
  return (
    update.sessionUpdate === 'config_option_update' ||
    update.sessionUpdate === 'current_mode_update'
  )
}

/** Update options before journaling so synchronous reads see the latest frame. Returns true when live steering changed. */
export function routeAcpSessionEvent(
  session: Pick<AcpStructuredSession, 'lane' | 'options'> & {
    turns?: Pick<AcpStructuredSession['turns'], 'typed' | 'syncQueueBoundary'> | null
  },
  event: AcpSessionEvent,
  at: number,
  reattaching = false
): boolean {
  let steeringChanged = false
  if (
    event.kind === 'known' &&
    event.notification.sessionId === session.lane.translator.providerSessionId
  ) {
    const { update } = event.notification
    const receipt = !reattaching ? session.options.steerReceipt : undefined
    if (
      receipt &&
      update.sessionUpdate === 'agent_message_chunk' &&
      update.content.type === 'text' &&
      (update.content.text === receipt || update.content.text === `${receipt}\n`)
    ) {
      session.options.steerReceipt = undefined
      return false
    }
    if (update.sessionUpdate === 'available_commands_update') {
      steeringChanged = session.options.adoptCommands(update.availableCommands)
    } else if (update.sessionUpdate === 'config_option_update') {
      session.options.adoptConfigOptions(update.configOptions)
    } else if (update.sessionUpdate === 'current_mode_update') {
      // A mode the agent switched to itself, e.g. after an approval that allows every edit.
      session.options.adoptCurrentMode(update.currentModeId)
    }
  }
  const deliver = (): void => deliverAcpSessionEvent(session, event, at, reattaching)
  const update = event.kind === 'known' ? event.notification.update : undefined
  const command = session.options.dialect.contextReport
  // A kept agent replays a reply this app never asked for; only one the person typed is shown.
  const replayed = command && !session.turns?.typed(`/${command.name}`) ? command : undefined
  const { hidden } = session.lane.translator.context
  if (reattaching || !hidden.withholds(update, deliver, replayed)) {
    deliver()
  }
  return steeringChanged
}

function deliverAcpSessionEvent(
  session: Parameters<typeof routeAcpSessionEvent>[0],
  event: AcpSessionEvent,
  at: number,
  reattaching: boolean
): void {
  if (absorbsAcpModelCommandOutput(session.options, event)) {
    return
  }
  const { translator } = session.lane
  session.lane.apply(
    reattaching
      ? translator.notification(
          'session/update',
          asReattachHistory(event.kind === 'known' ? event.notification : event.raw),
          at
        )
      : translator.sessionEvent(event, at)
  )
  if (!reattaching) {
    const phase =
      event.kind === 'known'
        ? session.options.dialect.agentPhase?.(event.notification.update)
        : undefined
    if (phase) {
      session.lane.agentTurn.observePhase(phase)
    }
    const kind = event.kind === 'known' ? event.notification.update.sessionUpdate : undefined
    if (kind === 'usage_update' && session.options.dialect.usageEndsAgentTurn) {
      session.lane.agentTurn.finish()
    }
    // Text/thought chunks never alter background-work trackers, and beforeUpdate already cleared any boundary.
    if (kind !== 'agent_message_chunk' && kind !== 'agent_thought_chunk') {
      session.turns?.syncQueueBoundary()
    }
  }
}
