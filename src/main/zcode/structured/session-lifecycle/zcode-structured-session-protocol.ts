import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  StructuredAgentSessionCommandRun,
  StructuredAgentSessionEndedEvent,
  StructuredAgentSessionLifecycleEvent
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type {
  ZcodeAppServerConnection,
  ZcodeAppServerExit
} from '../../app-server/zcode-app-server-connection-types'
import { isZcodeSessionNotFound } from '../../app-server/zcode-app-server-errors'
import { buildZcodeProviderRuntimeHeadersReply } from '../credentials/zcode-account-config-push'
import type { ZcodeStructuredResolvedLaunch } from '../launch/zcode-structured-launch-resolution'
import { permissionModeOfZcodeMode } from '../options/zcode-collaboration-modes'
import type { ZcodeStructuredOptions } from '../options/zcode-structured-options'
import type { ZcodeStructuredPrompts } from '../prompts/zcode-structured-prompts'
import { zcodeReadOnlyAnswer } from '../prompts/zcode-structured-read-only'
import type { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

export type ZcodeSessionProtocolContext = {
  readonly sessionId: string
  readonly fence: number
  readonly generation: string
  readonly launch: ZcodeStructuredResolvedLaunch
  readonly connection: ZcodeAppServerConnection
  readonly options: ZcodeStructuredOptions
  readonly logger?: StructuredAgentSessionLogger
  readonly getLane: () => ZcodeStructuredLane | null
  readonly getPrompts: () => ZcodeStructuredPrompts | null
  readonly getProviderSessionId: () => string | null
  readonly isClosedOrExited: () => boolean
  readonly onCompacted: () => void
  readonly clearActiveCompact: () => void
  readonly getActiveCompact: () => StructuredAgentSessionCommandRun | null
  readonly onLifecycle: (event: StructuredAgentSessionLifecycleEvent) => void
  readonly onDispatchSettledLate: (input: {
    sessionId: string
    clientMessageId: string
    providerIdentity: { provider: 'zcode'; sessionId: string; uuid: string }
  }) => void
  readonly refreshSubagents: () => Promise<void>
}

export function handleZcodeServerRequest(
  ctx: ZcodeSessionProtocolContext,
  method: string,
  params: unknown,
  id: number | string
): void {
  if (method === 'session/requestRuntimePreferences') {
    ctx.connection.respond(id, {
      askUserQuestionAutoResolutionEnabled: false,
      memoryEnabled: false,
      nativeSearchEnhancementsEnabled: false,
      toolSearchMode: 'off',
      totalTokensReminderEnabled: false,
      agentAlwaysBackgroundEnabled: true
    })
    return
  }
  if (method === 'session/readReplyLanguage') {
    ctx.connection.respond(id, { language: 'en' })
    return
  }
  if (method === 'interaction/requestProviderRuntimeHeaders') {
    const reply = buildZcodeProviderRuntimeHeadersReply(params, ctx.launch.account)
    const lane = ctx.getLane()
    if (reply.routedModel && lane) {
      const notices = lane.translator.noteRoutedModel(
        `${reply.routedModel.providerId}/${reply.routedModel.modelId}`,
        Date.now()
      )
      if (notices.length > 0) {
        lane.applyAll(notices)
      }
    }
    ctx.connection.respond(id, reply.response)
    return
  }
  if (method === 'interaction/requestOfficialMcpAuthHeaders') {
    ctx.connection.respondWithError(id, -32000, 'Official MCP auth is unavailable in Orca chats')
    return
  }
  if (ctx.launch.readOnly) {
    const refusal = zcodeReadOnlyAnswer(method, ctx.launch.readOnly)
    if (refusal) {
      ctx.connection.respond(id, refusal)
      return
    }
  }
  if (method === 'interaction/requestPermission' || method === 'interaction/requestUserInput') {
    const prompts = ctx.getPrompts()
    if (!prompts) {
      ctx.connection.respondWithError(id, -32000, 'Session is not ready for interactive prompts')
      return
    }
    void Promise.resolve()
      .then(() => prompts.handle(method, params, id))
      .catch((error: unknown) => {
        ctx.logger?.warn('ZCode interaction failed', {
          scope: 'zcode-interaction',
          method,
          error
        })
        ctx.connection.respondWithError(id, -32603, String(error))
      })
    return
  }
  ctx.connection.respondWithError(id, -32601, `Orca does not implement ZCode request "${method}"`)
}

export function handleZcodeNotification(
  ctx: ZcodeSessionProtocolContext,
  method: string,
  params: unknown
): void {
  const lane = ctx.getLane()
  if (!lane) {
    return
  }
  const now = Date.now()
  if (method === 'session/event') {
    const rec = asRecord(params)
    const event = asRecord(rec?.event) ?? rec
    const type = readString(event?.type)
    if (!type) {
      return
    }
    const rawPayload = event?.payload
    const eventTurnId = readString(event?.turnId)
    const payloadRec = asRecord(rawPayload)
    const payload =
      payloadRec && eventTurnId && !readString(payloadRec.turnId)
        ? { ...payloadRec, turnId: eventTurnId }
        : rawPayload
    if (type === 'message.upserted' && payloadRec?.compactBoundary) {
      ctx.onCompacted()
    }
    const reportedMode = payloadRec ? readString(payloadRec.mode) : undefined
    const hasPlanFlag = payloadRec !== null && typeof payloadRec.planEnabled === 'boolean'
    const hasKnownMode =
      reportedMode === 'plan' || permissionModeOfZcodeMode(reportedMode) !== undefined
    // Reflect live planEnabled / mode transitions (e.g. EnterPlanMode / ExitPlanMode) immediately.
    if (type === 'session.updated' && payloadRec && (hasPlanFlag || hasKnownMode)) {
      ctx.options.modes.adopt(reportedMode, payloadRec.planEnabled)
      ctx.onLifecycle({
        type: 'options-reported',
        sessionId: ctx.sessionId,
        fence: ctx.fence,
        acquisitionGeneration: ctx.generation,
        reportedOptions: ctx.options.reportedOptions(),
        ...(ctx.options.catalogListing() ? { catalogListing: ctx.options.catalogListing() } : {})
      })
    }
    const translated = lane.translator.sessionEvent(type, payload, now)
    if (translated.events.length > 0) {
      lane.applyAll(translated.events)
    }
    const providerSessionId = ctx.getProviderSessionId()
    if (translated.settledSend?.providerMessageId && providerSessionId) {
      ctx.onDispatchSettledLate({
        sessionId: ctx.sessionId,
        clientMessageId: translated.settledSend.clientMessageId,
        providerIdentity: {
          provider: 'zcode',
          sessionId: providerSessionId,
          uuid: translated.settledSend.providerMessageId
        }
      })
    }
    if (translated.shouldWithdrawPromptRequestId) {
      ctx.getPrompts()?.withdrawByRequestId(translated.shouldWithdrawPromptRequestId)
    }
    if (translated.turnEnded && ctx.getActiveCompact()) {
      if (type === 'turn.completed') {
        ctx.onCompacted()
      }
      ctx.clearActiveCompact()
    }
    if (translated.shouldRefreshSubagents) {
      void ctx.refreshSubagents()
    }
    return
  }

  if (method === 'session/stateUpdated' || method === 'state.updated') {
    const rec = asRecord(params)
    const snapshot = asRecord(rec?.snapshot) ?? asRecord(rec?.patch) ?? rec
    if (snapshot) {
      ctx.options.adoptSnapshot(snapshot)
      const usageEvents = lane.translator.contextUsageFromSnapshot(snapshot, now)
      if (usageEvents.length > 0) {
        lane.applyAll(usageEvents)
      }
      ctx.onLifecycle({
        type: 'options-reported',
        sessionId: ctx.sessionId,
        fence: ctx.fence,
        acquisitionGeneration: ctx.generation,
        reportedOptions: ctx.options.reportedOptions(),
        ...(ctx.options.catalogListing() ? { catalogListing: ctx.options.catalogListing() } : {})
      })
    }
  }
}

export async function refreshZcodeSubagentsAndChildren(
  ctx: ZcodeSessionProtocolContext
): Promise<void> {
  const sid = ctx.getProviderSessionId()
  const lane = ctx.getLane()
  if (!sid || !lane || ctx.isClosedOrExited()) {
    return
  }
  try {
    const roster = await ctx.connection.request(
      'session/subagents',
      { sessionId: sid },
      { timeoutMs: 10_000 }
    )
    const childIds = lane.subagents.hydrateRoster(roster, Date.now())
    for (const childId of childIds) {
      try {
        const messages = await ctx.connection.request(
          'session/messages',
          { sessionId: childId, direction: 'forward', limit: 200 },
          { timeoutMs: 10_000 }
        )
        const events = lane.subagents.projectChildMessages(childId, messages)
        if (events.length > 0) {
          lane.applyAll(events)
        }
      } catch {
        // Child session may not have persisted messages yet.
      }
    }
  } catch (error) {
    // Fresh sessions with no persisted turns return -32004; treat as no subagents.
    if (!isZcodeSessionNotFound(error)) {
      ctx.logger?.warn('ZCode subagents refresh failed', {
        scope: 'zcode-subagents',
        sessionId: ctx.sessionId,
        error
      })
    }
  }
}

export function finishZcodeSessionExit(
  ctx: ZcodeSessionProtocolContext,
  error: Error,
  facts: ZcodeAppServerExit
): void {
  ctx.getPrompts()?.withdrawAll('agentEnded')
  const now = Date.now()
  const lane = ctx.getLane()
  if (lane) {
    lane.apply({
      type: 'session.ended',
      verdict: facts.requestedClose
        ? { state: 'interrupted', completedAt: now }
        : { state: 'unverifiable' },
      endedAt: now
    })
    lane.flush()
    lane.subagents.noteSessionEnded(now)
    lane.dispose()
  }
  const ended: StructuredAgentSessionEndedEvent = {
    type: 'ended',
    sessionId: ctx.sessionId,
    reason: error.message,
    cause: facts.requestedClose ? 'requested-close' : 'unexpected-exit',
    processExit: facts.processExit,
    ...(facts.deathEvidenceKind ? { deathEvidenceKind: facts.deathEvidenceKind } : {}),
    ...(facts.outcomeLost ? { outcomeLost: facts.outcomeLost } : {}),
    fence: ctx.fence,
    acquisitionGeneration: ctx.generation,
    observedAt: now
  }
  ctx.onLifecycle(ended)
}
