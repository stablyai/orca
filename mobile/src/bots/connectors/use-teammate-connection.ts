// A teammate's change to one place the shared bot is in: off it, or back in a GitHub org.
import { BOTS_SHARE_CONNECTION_SET_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { BotConnectionChange } from '../../../../src/shared/rpc-contract/bots-connector-setup-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { botConnectionSet } from '../core/bot-sheet-operations'
import type { PhoneBot } from '../core/host-bots-operations'
import { botSaveErrorMessage } from '../core/mobile-bot-sheet-copy'
import { failToast } from '../../components/feedback/fail-toast'

/** Answers whether it saved. */
export type TeammateConnection = (change: BotConnectionChange) => Promise<boolean>

/** Null for the owner, who saves the bot, and on a host without the call. */
export function useTeammateConnection(props: {
  client: RpcClient | null
  routeBot: { bot: PhoneBot; applyBot: (bot: PhoneBot) => void }
  hostName: string
  showToast: (message: string, durationMs?: number) => void
}): TeammateConnection | null {
  const { client, hostName, showToast } = props
  const { bot, applyBot } = props.routeBot
  const capable = useRouteCapability(BOTS_SHARE_CONNECTION_SET_CAPABILITY)
  if (!client || !bot.shareViewer || !capable) {
    return null
  }
  return async (change) => {
    try {
      const params = { botId: bot.id, ...change }
      const reply = botConnectionSet.interpret(
        await botConnectionSet.request(client, params, { failWhenDisconnected: true })
      )
      applyBot(reply.bot)
      return true
    } catch (error) {
      failToast(showToast, botSaveErrorMessage(error, hostName), 1800)
      return false
    }
  }
}
