import type { AgentModelCatalogLiveListing } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type { AcpSessionEvent } from '../protocol/acp-session-events'
import type { StructuredAgentSessionOptionsReportedEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import { acpNotificationEnvelopeSchema } from '../protocol/acp-session-events'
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
    'sessionId' | 'fence' | 'acquisitionGeneration' | 'options' | 'permissionModes' | 'spec'
  >,
  onEvent: AcpStructuredSessionAdapterDeps['onEvent'],
  steering: 'inject' | 'queue' | undefined = session.options.dialect.steerCommand
    ? session.options.hasSteerCommand
      ? 'inject'
      : 'queue'
    : undefined,
  details?: {
    commandSelection?: StructuredAgentSessionOptionsReportedEvent['commandSelection']
    listing?: AgentModelCatalogLiveListing
  }
): void {
  onEvent?.({
    type: 'options-reported',
    ...(details?.commandSelection ? { commandSelection: details.commandSelection } : {}),
    sessionId: session.sessionId,
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    reportedOptions: {
      ...session.options.observedCurrent(session.permissionModes),
      ...(session.spec.agent === 'omp' ? { fallbackModel: session.options.answering?.model } : {})
    },
    ...(steering ? { steering } : {}),
    ...(listsEveryAcpModel(session.options)
      ? { catalogListing: details?.listing ?? session.options.modelListing.update() }
      : {})
  })
}

/** Hints deferred permission retries and reports observed option updates for a ready session. */
export function reportAcpReadySessionUpdate(
  session: AcpStructuredSession,
  update: SessionUpdate,
  onEvent: AcpStructuredSessionAdapterDeps['onEvent'],
  steeringChanged: boolean,
  live: boolean
): void {
  const send = live ? session.turns.activePrompt : undefined
  if (update.sessionUpdate === 'usage_update' || reportsAcpOptions(update)) {
    noteAcpDeferredPermissionActivity(session, 'settled')
  } else if (STREAMING_UPDATES.has(update.sessionUpdate)) {
    noteAcpDeferredPermissionActivity(session, 'streaming')
  }
  // After a command starts generating, a switch may just be a temporary fallback.
  if (
    send?.commandSelection &&
    (STREAMING_UPDATES.has(update.sessionUpdate) ||
      update.sessionUpdate.startsWith('plan') ||
      update.sessionUpdate.startsWith('compaction_'))
  ) {
    send.commandSelection = undefined
  }
  if (reportsAcpOptions(update) || steeringChanged) {
    const commandSelection =
      send?.commandSelection &&
      update.sessionUpdate === 'config_option_update' &&
      session.turns.acceptsRequests
        ? send.commandSelection(update.configOptions)
        : undefined
    if (live && session.spec.agent === 'omp' && update.sessionUpdate === 'config_option_update') {
      observeOmpAnswer(session, !!commandSelection)
    }
    reportAcpOptions(
      session,
      onEvent,
      undefined,
      commandSelection ? { commandSelection } : undefined
    )
  }
  const { silentTurnRunning, agentPhase } = session.options.dialect
  if (live && silentTurnRunning && agentPhase?.(update) === 'ended') {
    void followAcpSilentTurn(session, silentTurnRunning)
  }
}

// ACP reports a model change without a cause. Only compare an ordinary live prompt with its applied selection.
function observeOmpAnswer(session: AcpStructuredSession, commanded: boolean): void {
  const { options, turns } = session
  const source = turns.activePrompt?.answeringFor
  const selection = options.settledSelection
  const model = selection?.model
  if (
    source &&
    turns.acceptsRequests &&
    model &&
    model !== 'default' &&
    model !== source.original
  ) {
    options.answering = { ...source, model }
  } else if (
    commanded ||
    (options.answering && options.currentModel() !== options.answering.model)
  ) {
    options.answering = undefined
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
  session: AcpStructuredSession,
  onEvent: AcpStructuredSessionAdapterDeps['onEvent']
): void {
  const prompt = session.turns.activePrompt
  if (prompt?.answeringFor) {
    prompt.answeringFor = undefined
  }
  if (session.options.answering) {
    session.options.answering = undefined
    onEvent?.({
      type: 'options-reported',
      sessionId: session.sessionId,
      fence: session.fence,
      acquisitionGeneration: session.acquisitionGeneration,
      reportedOptions: { fallbackModel: undefined }
    })
  }
  if (session.options.dialect.effortChangesModel || session.options.dialect.probesModelEfforts) {
    reportAcpOptions(session, onEvent)
  }
}

/** Updates that change the session's options, each of which reports them to the chat. */
function reportsAcpOptions(update: SessionUpdate): boolean {
  return (
    update.sessionUpdate === 'config_option_update' ||
    update.sessionUpdate === 'current_mode_update'
  )
}

/** Update options before journaling so synchronous reads see the latest frame. Returns true when live steering changed. */
export function routeAcpSessionEvent(
  session: Pick<AcpStructuredSession, 'lane' | 'options' | 'permissionModes'> & {
    connection?: Pick<AcpStructuredSession['connection'], 'kept'> | null
    turns?: Pick<AcpStructuredSession['turns'], 'typedCommandSource' | 'syncQueueBoundary'> | null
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
      session.options.adoptCurrentMode(update.currentModeId, session.permissionModes)
    }
  }
  const liveRootUpdate =
    !reattaching &&
    event.kind === 'known' &&
    event.notification.sessionId === session.lane.translator.providerSessionId &&
    acpNotificationEnvelopeSchema.safeParse(event.notification).data?._meta?.isReplay !== true
  const deliver = (): void =>
    deliverAcpSessionEvent(session, event, at, reattaching, liveRootUpdate)
  const update = event.kind === 'known' ? event.notification.update : undefined
  const replayed = session.connection?.kept?.expectsEarlierOutput
    ? session.options.contextReport
    : undefined
  const restored =
    replayed !== undefined && session.turns?.typedCommandSource(`/${replayed.name}`) === 'restored'
  const { hidden } = session.lane.translator.context
  if (reattaching || !hidden.withholds(update, deliver, replayed, restored)) {
    deliver()
  }
  return steeringChanged
}

function deliverAcpSessionEvent(
  session: Parameters<typeof routeAcpSessionEvent>[0],
  event: AcpSessionEvent,
  at: number,
  reattaching: boolean,
  liveRootUpdate: boolean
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
      liveRootUpdate && event.kind === 'known'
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
