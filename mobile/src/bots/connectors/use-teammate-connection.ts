// A teammate's change to one place the shared bot is in: off it, or back in a GitHub org.
import { BOTS_SHARE_CONNECTOR_ACTIONS_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import type { BotConnectionChange } from '../../../../src/shared/rpc-contract/bots-connector-setup-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { botConnectionSet } from '../core/bot-sheet-operations'
import type { PhoneBot } from '../core/host-bots-operations'
import { botSaveErrorMessage } from '../core/mobile-bot-sheet-copy'

/** Answers whether it saved. Null for the owner, who saves the bot, and on a host too old for teammates. */
export function useTeammateConnection(props: {
  client: RpcClient | null
  bot: PhoneBot
  hostName: string
  showToast: (message: string, durationMs?: number) => void
}): ((change: BotConnectionChange) => Promise<boolean>) | null {
  const { client, bot, hostName, showToast } = props
  const capable = useRouteCapability(BOTS_SHARE_CONNECTOR_ACTIONS_CAPABILITY)
  if (!client || !bot.shareViewer || !capable) {
    return null
  }
  return async (change) => {
    try {
      const params = { botId: bot.id, ...change }
      botConnectionSet.interpret(
        await botConnectionSet.request(client, params, { failWhenDisconnected: true })
      )
      return true
    } catch (error) {
      showToast(botSaveErrorMessage(error, hostName), 1800)
      return false
    }
  }
}
