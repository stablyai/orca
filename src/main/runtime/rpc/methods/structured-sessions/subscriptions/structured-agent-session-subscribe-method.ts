import { defineStreamingMethod } from '../../../core'
import { providerReceivedCap } from '../../../../../../shared/agent-session/view/live-read/agent-session-provider-received'
import { decorateProviderReceived } from '../../../../../native-chat/agent-session-wire/publication/subscribers/agent-session-provider-received'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { sendingTextAppends } from '../../../../../../shared/agent-session/view/live-read/agent-session-text-append'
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
import { SubscribeParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-subscribe-params'
import * as queuedImages from '../attachments/structured-agent-session-queued-image-capability'
import { projectReceiptDeviceEvent } from './structured-agent-session-receipt-devices'
import {
  liveTextViewerKey,
  registerLiveTextViewer
} from './structured-agent-session-live-text-viewers'

export const STRUCTURED_AGENT_SESSION_SUBSCRIBE_METHOD = defineStreamingMethod({
  name: 'agentSession.subscribe',
  permission: 'workspace',
  params: SubscribeParams,
  handler: async (params, ctx, emitFrame) => {
    const { capabilities } = params
    const host = await requireInstalledHost(ctx, params.sessionId)
    const desktop = ctx.caller?.kind === 'desktop' && ctx.clientId === 'desktop-renderer'
    const record =
      desktop && !isBotGroupMemberSession(params.sessionId)
        ? host.deps.store.getConversation(params.sessionId)
        : undefined
    const cap =
      record?.location.executionHostId === LOCAL_EXECUTION_HOST_ID && !record.location.wslDistro
        ? providerReceivedCap(record.provider)
        : 0
    const appends =
      capabilities?.textAppend === 1 ? sendingTextAppends(emitFrame, capabilities) : null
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
      commandsOnRequest: clientRequestsCommands(ctx),
      readsCurrentRequests: clientReadsCurrentRequests(ctx),
      id: subscriptionId,
      sessionId: params.sessionId,
      ...queuedImages.queuedImageSubscriber(ctx),
      projectQueuePublication: (publication) =>
        queuedImages.projectQueuedImageCardPublication(publication, ctx),
      ...(cap ? { providerReceivedCap: cap, postProviderReceived: emitFrame } : {}),
      emit: (event, providerReceived) => {
        const projected = projectReceiptDeviceEvent(
          projectTurnItemEvent(
            projectBackgroundTaskEvent(event, ctx),
            ctx,
            host.sessionAgent(params.sessionId)
          ),
          ctx
        )
        const post = providerReceived
          ? (encoded: typeof projected) => emitFrame(decorateProviderReceived(encoded, providerReceived))
          : emitFrame
        return appends ? appends.withPost(projected, post) : post(projected)
      },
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
            onLiveTextShown: (set: (shown: boolean, restate?: boolean) => void) => {
              releaseViewer = registerLiveTextViewer(
                viewer,
                capabilities?.liveTextViewer?.seq ?? 0,
                set
              )
            }
          }
        : {}),
      // Every phone's app, whatever its version, ends a stream over a frame its bridge cannot carry.
      ...(ctx.clientKind === 'mobile' ? { boundedFrames: true } : {})
    })
    if (stream.isClosed()) {
      releaseViewer()
      dispose()
      return
    }
    recordMobileViewOpened(ctx, {
      surface: 'chat',
      viewKey: `agentSession:${params.sessionId}`,
      agent: () => host.sessionAgent(params.sessionId)
    })
  }
})
