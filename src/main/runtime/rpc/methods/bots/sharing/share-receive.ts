// Receiving a bot by link: its review, or a copy's original. Making the bot is `bots.create` with
// `fromShare`.
import { BotShareReviewParams } from '#shared/rpc-contract/bots-share-params'
import { defineMethod } from '../../../core'
import { assertTrustedCaller } from './bots-share'

export const BOT_SHARE_RECEIVE_METHODS = [
  defineMethod({
    name: 'bots.share.review',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: BotShareReviewParams,
    handler: async ({ shareId, versionId }, context) => {
      assertTrustedCaller(context)
      return {
        review: await (await context.runtime.parts.bots.botShares()).review(shareId, versionId)
      }
    }
  })
]
