// Host RPC methods for reviewing / retrying Lark messages that did not reach a chat.
import type {
  ConnectorLarkDismissReviewResult,
  ConnectorLarkResult,
  ConnectorLarkRetryReviewResult
} from '../../../../shared/connector-bot-lark-contract'
import { BotLarkAppId } from '../../../../shared/rpc-contract/bots-connector-setup-params'
import { dismissStoredLarkReviews, retryLarkReviewForHost } from '../../../lark/lark-review'
import { defineMethod } from '../core'
import { larkHostRpc as larkRpc } from './lark-host-rpc'

const ok = <T>(value: T): ConnectorLarkResult<T> => ({ ok: true, value })

export const LARK_REVIEW_METHODS = [
  defineMethod({
    name: 'bots.lark.retryReview',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkAppId,
    handler: ({ appId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkRetryReviewResult>> =>
      larkRpc.withHost(ctx, async (host) => {
        const retried = await retryLarkReviewForHost(host, appId)
        host.deps.onStateChanged?.()
        return ok({ retried })
      })
  }),
  defineMethod({
    name: 'bots.lark.dismissReview',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: BotLarkAppId,
    handler: ({ appId }, ctx): Promise<ConnectorLarkResult<ConnectorLarkDismissReviewResult>> =>
      larkRpc.withHost(ctx, async (host) => {
        const dismissed = dismissStoredLarkReviews(host.stateStore, appId)
        host.deps.onStateChanged?.()
        return ok({ dismissed })
      })
  })
]
