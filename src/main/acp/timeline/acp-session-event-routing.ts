import type { AcpSessionEvent } from '../protocol/acp-session-events'
import type { StructuredAgentSessionOptionsReportedEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { SessionConfigOption, SessionUpdate } from '../generated/acp-protocol.generated'
import { acpCurrentModelAndEffort } from '../options/acp-model-menu'
import { absorbsAcpModelCommandOutput } from '../turns/acp-model-command'
import { noteAcpDeferredPermissionActivity } from '../options/acp-deferred-permission-mode'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { asReattachHistory } from '../history/acp-reattach-history'

type CommandSelection = StructuredAgentSessionOptionsReportedEvent['commandSelection']
type OptionChange = 'steering' | CommandSelection

const STREAMING_UPDATES = new Set<SessionUpdate['sessionUpdate']>([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update'
])

function emitOptionsReported(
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
  commandSelection?: CommandSelection
): void {
  onEvent?.({
    ...(commandSelection ? { commandSelection } : {}),
    type: 'options-reported',
    sessionId: session.sessionId,
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    reportedOptions: session.options.observedCurrent(session.permissionModes),
    ...(steering ? { steering } : {}),
    catalogListing: session.options.modelListing.update()
  })
}

/** Hints deferred permission retries and reports observed option updates for a ready session. */
export function reportAcpReadySessionUpdate(
  session: AcpStructuredSession,
  update: SessionUpdate,
  onEvent: AcpStructuredSessionAdapterDeps['onEvent'],
  change?: OptionChange
): void {
  if (update.sessionUpdate === 'usage_update' || reportsAcpOptions(update)) {
    noteAcpDeferredPermissionActivity(session, 'settled')
  } else if (STREAMING_UPDATES.has(update.sessionUpdate)) {
    noteAcpDeferredPermissionActivity(session, 'streaming')
  }
  if (reportsAcpOptions(update) || change) {
    emitOptionsReported(session, onEvent, undefined, change === 'steering' ? undefined : change)
  }
}

/** Tells the chat its agent steers, answered after the open. */
export function reportAcpSteeringConfirmed(
  session: Parameters<typeof emitOptionsReported>[0],
  onEvent: AcpStructuredSessionAdapterDeps['onEvent']
): void {
  emitOptionsReported(session, onEvent, 'inject')
}

/** Publishes updated per-model effort menus after a live model switch on model-specific ACP agents. */
export function reportAcpModelOptionSwitch(
  session: Parameters<typeof emitOptionsReported>[0],
  onEvent: AcpStructuredSessionAdapterDeps['onEvent']
): void {
  if (session.options.dialect.effortChangesModel || session.options.dialect.probesModelEfforts) {
    emitOptionsReported(session, onEvent)
  }
}

/** Updates that change the session's options, each of which reports them to the chat. */
export function reportsAcpOptions(update: SessionUpdate): boolean {
  return (
    update.sessionUpdate === 'config_option_update' ||
    update.sessionUpdate === 'current_mode_update'
  )
}

/** Compare concrete values before adoption retires the launch or /model selector. */
function commandSelectionChange(
  options: AcpStructuredSession['options'],
  configOptions: SessionConfigOption[]
): CommandSelection {
  const before = options.settledSelection
  if (!before?.model) {
    return
  }
  const { model, effort } = acpCurrentModelAndEffort(options.dialect, configOptions, null)
  if (!model || model === 'default') {
    return
  }
  const changedModel = before.model !== model
  const changedEffort = !!before.effort && !!effort && before.effort !== effort
  if (!changedModel && !changedEffort) {
    return
  }
  const previous = {
    model: options.appliedInput.get('model') ?? before.model,
    effort: options.appliedInput.get('effort') ?? before.effort
  }
  const replaceModel = changedModel || previous.model.endsWith(`:${before.effort}`)
  return {
    previous,
    next: {
      ...(replaceModel ? { model } : {}),
      ...(changedEffort ? { effort } : {})
    }
  }
}

/** Update options before journaling so synchronous reads see the latest frame. */
export function routeAcpSessionEvent(
  session: Pick<AcpStructuredSession, 'lane' | 'options' | 'spec'> & {
    turns?: Pick<AcpStructuredSession['turns'], 'activeCommand' | 'syncQueueBoundary'> | null
  },
  event: AcpSessionEvent,
  at: number,
  reattaching = false
): OptionChange {
  let change: OptionChange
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
      return
    }
    if (update.sessionUpdate === 'available_commands_update') {
      if (session.options.adoptCommands(update.availableCommands)) {
        change = 'steering'
      }
    } else if (update.sessionUpdate === 'config_option_update') {
      // ACP gives no reason for a switch. Don't pin a fallback from ordinary generation.
      const selection =
        session.spec.agent === 'omp' &&
        !reattaching &&
        event.notification._meta?.isReplay !== true &&
        session.turns?.activeCommand
          ? commandSelectionChange(session.options, update.configOptions)
          : undefined
      session.options.adoptConfigOptions(update.configOptions)
      if (selection) {
        change = selection
        const { previous, next } = selection
        // Don't skip a later pick of the old value. Keep an alias across effort-only changes.
        if (next.model) {
          session.options.appliedInput.delete('model')
        } else if (previous.model && previous.model !== session.options.currentModel()) {
          session.options.adoptOwnWrite('model', previous.model, session.options.currentModel())
        }
        if (next.effort) {
          session.options.appliedInput.delete('effort')
        }
      }
    } else if (update.sessionUpdate === 'current_mode_update') {
      // A mode the agent switched to itself, e.g. after an approval that allows every edit.
      session.options.adoptCurrentMode(update.currentModeId)
    }
  }
  const deliver = (): void => deliverAcpSessionEvent(session, event, at, reattaching)
  const update = event.kind === 'known' ? event.notification.update : undefined
  const command = session.options.dialect.contextReport
  // A kept agent replays a reply this app never asked for; only one the person typed is shown.
  const replayed = command && session.turns?.activeCommand !== command.name ? command : undefined
  const { hidden } = session.lane.translator.context
  if (reattaching || !hidden.withholds(update, deliver, replayed)) {
    deliver()
  }
  return change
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
