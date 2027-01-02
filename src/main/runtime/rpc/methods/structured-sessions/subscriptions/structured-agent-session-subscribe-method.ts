import { SHARE_BY_SESSION } from '#shared/bots/sharing/bot-share-rpc-methods'
import { defineStreamingMethod } from '../../../core'
import { sendingTextAppends } from '#shared/agent-session/view/live-read/agent-session-text-append'
import { recordMobileViewOpened } from '../../../../../telemetry/mobile-client-telemetry'
import { clientRequestsCommands } from '../structured-agent-session-policy'
import { clientReadsCurrentRequests } from '../conversation/structured-agent-session-current-requests'
import { clientSupportsSnapshotCatchUp } from '../history/structured-agent-session-history-capability'
import {
  backgroundTaskSubscriberProjection,
  projectBackgroundTaskEvent
} from '../history/structured-agent-session-background-task-capability'
import { projectTurnItemEvent } from '../history/structured-agent-session-turn-item-capability'
import { requireInstalledStructuredHost as requireInstalledHost } from '../creation/structured-agent-session-gate'
import { bindStructuredAgentSessionStream } from './structured-agent-session-status-stream'
import { structuredAgentSessionSubscriptionId as subscriptionIdFor } from './structured-agent-session-subscription-id'
import { SubscribeParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-subscribe-params'
import * as queuedImages from '../attachments/structured-agent-session-queued-image-capability'
import { projectReceiptDeviceEvent } from './structured-agent-session-receipt-devices'
import {
  liveTextViewerKey,
  registerLiveTextViewer
} from './structured-agent-session-live-text-viewers'
import { noteSharedChatOpened } from '../../../../../bots/team-share/bot-chat-shares'
import { actingTeammateOf } from '../../../../../bots/team-share/bot-share-chats'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'
import { actingShareScopeOf } from '../../../../../bots/team-share/teammate-view-caller'

export const STRUCTURED_AGENT_SESSION_SUBSCRIBE_METHOD = defineStreamingMethod({
  name: 'agentSession.subscribe',
  permission: 'workspace',
  share: SHARE_BY_SESSION,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: SubscribeParams,
  handler: async (params, ctx, emitFrame) => {
    const { capabilities } = params
    const appends =
      capabilities?.textAppend === 1 ? sendingTextAppends(emitFrame, capabilities) : null
    const emit = appends ?? emitFrame
    const host = await requireInstalledHost(ctx, params.sessionId)
    const subscriptionId = subscriptionIdFor(ctx, params.sessionId)
    // A stream reads; it never keeps an agent alive or starts one.
    let dispose = (): void => {}
    let releaseViewer = (): void => {}
    const viewer =
      capabilities?.liveTextViewer !== undefined
        ? liveTextViewerKey(params.sessionId, capabilities.liveTextViewer.id)
        : undefined
    const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => {
      releaseViewer()
      dispose()
    })
    if (stream.isClosed()) {
      return
    }
    const projectBackgroundTasks = backgroundTaskSubscriberProjection(ctx)
    // Resolve once registered; the opening snapshot follows on the stream. A racing close disposes it.
    dispose = await host.subscribe({
      ...(projectBackgroundTasks ? { projectBackgroundTasks } : {}),
      ...(actingShareScopeOf(ctx.callerScope) ? { teammate: true } : {}),
      commandsOnRequest: clientRequestsCommands(ctx),
      readsCurrentRequests: clientReadsCurrentRequests(ctx),
      id: subscriptionId,
      sessionId: params.sessionId,
      ...queuedImages.queuedImageSubscriber(ctx),
      projectQueuePublication: (publication) =>
        queuedImages.projectQueuedImageCardPublication(publication, ctx),
      emit: (event) =>
        emit(
          projectReceiptDeviceEvent(
            projectTurnItemEvent(
              projectBackgroundTaskEvent(event, ctx),
              ctx,
              host.reads.sessionAgent(params.sessionId)
            ),
            ctx
          )
        ),
      end: (cause) => {
        if (stream.isClosed()) {
          return
        }
        console.warn('[agent-session] ending stream after a failed frame', params.sessionId, cause)
        try {
          emitFrame({ type: 'end' })
        } catch {
          // The transport is gone; releasing the stream below is all that is left to do.
        }
        stream.close()
      },
      ...(params.cursor ? { cursor: params.cursor } : {}),
      snapshotCatchUp: clientSupportsSnapshotCatchUp(ctx),
      ...(capabilities?.promptSuggestions === 1 ? { showsPromptSuggestions: true } : {}),
      ...(appends ? { holdsTextBase: appends.holdsBase } : {}),
      ...(viewer
        ? {
            liveTextViewer: viewer,
            liveTextShown: capabilities?.liveTextViewer?.shown === true,
            onLiveTextShown: (set: (shown: boolean) => void) => {
              releaseViewer = registerLiveTextViewer(
                viewer,
                capabilities?.liveTextViewer?.seq ?? 0,
                set
              )
            }
          }
        : {}),
      // Every phone's app, whatever its version, ends a stream over a frame its bridge cannot carry.
      ...(ctx.clientKind === 'mobile'
        ? {
            boundedFrames: true,
            ...(clientReadsCurrentRequests(ctx) ? { scope: 'own-agent' as const } : {})
          }
        : {})
    })
    if (stream.isClosed()) {
      releaseViewer()
      dispose()
      return
    }
    const teammate = actingTeammateOf(ctx)
    if (teammate) {
      noteSharedChatOpened(ctx.runtime, teammate, params.sessionId)
    }
    recordMobileViewOpened(ctx, {
      surface: 'chat',
      viewKey: `agentSession:${params.sessionId}`,
      agent: () => host.reads.sessionAgent(params.sessionId)
    })
  }
})
