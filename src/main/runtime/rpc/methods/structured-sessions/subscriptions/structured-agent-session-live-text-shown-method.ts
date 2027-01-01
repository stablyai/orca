import { defineMethod } from '../../../core'
import { LiveTextShownParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-subscribe-params'
import {
  liveTextViewerKey,
  setLiveTextViewerShown
} from './structured-agent-session-live-text-viewers'
import { SHARE_BY_SESSION } from '#shared/bots/sharing/bot-share-rpc-methods'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

/** A live-text viewer says it is shown or hidden; its streams of the chat follow, whichever
 *  connection carries them (a remote desktop's streams ride their own sockets). */
export const STRUCTURED_AGENT_SESSION_LIVE_TEXT_SHOWN_METHOD = defineMethod({
  name: 'agentSession.liveTextShown',
  permission: 'workspace',
  share: SHARE_BY_SESSION,
  // Whether the phone's chat is on screen; gated on agent-session.live-text-viewer.v1.
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: LiveTextShownParams,
  handler: (params): RpcResultByMethod['agentSession.liveTextShown'] => {
    setLiveTextViewerShown(
      liveTextViewerKey(params.sessionId, params.viewerId),
      params.shown,
      params.seq,
      params.suggestions
    )
    return { ok: true as const }
  }
})
