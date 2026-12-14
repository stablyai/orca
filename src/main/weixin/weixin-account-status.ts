// One Weixin account as the connector card reads it, from the saved credential and live host state.
import type { ConnectorWeixinAccountStatus } from '../../shared/connector-bot-weixin-contract'
import type { WeixinAccountCredential } from './weixin-credential-store'
import type { WeixinPollerDiagnostics } from './weixin-poller'
import type { WeixinPendingOwner } from './weixin-state-store'

export type WeixinStatusFacts = {
  credential: WeixinAccountCredential
  pendingOwner: WeixinPendingOwner | null
  poller: WeixinPollerDiagnostics
  replyProblem?: string | null
  /** Epoch ms a server-side pause ends; absent when not paused. */
  sessionPausedUntil?: number | null
  /** The host's clock, so an already-expired pause is not shown as upcoming. */
  now?: number
}

export function weixinAccountStatus(facts: WeixinStatusFacts): ConnectorWeixinAccountStatus {
  const { credential, pendingOwner, poller } = facts
  const problem = facts.replyProblem
  return {
    ilinkBotId: credential.ilinkBotId,
    botId: credential.botId,
    ...(credential.botName ? { botName: credential.botName } : {}),
    ...(credential.scanUserId ? { scanUserId: credential.scanUserId } : {}),
    ...(credential.ownerUserId ? { ownerUserId: credential.ownerUserId } : {}),
    ...(credential.ownerName ? { ownerName: credential.ownerName } : {}),
    ...(pendingOwner ? { pendingOwnerUserId: pendingOwner.userId } : {}),
    pollState: poller.pollState,
    ...(facts.sessionPausedUntil && facts.sessionPausedUntil > (facts.now ?? Date.now())
      ? { sessionPausedUntil: facts.sessionPausedUntil }
      : {}),
    ...(problem ? { lastError: problem } : poller.lastError ? { lastError: poller.lastError } : {})
  }
}
