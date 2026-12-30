import type { BotGroup, BotGroupMessage } from '../../../shared/bots/groups/bot-group'
import { stampBotGroupHost } from './bot-group-catalog-snapshot'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import { isBackendUnavailableError } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { waitForOrca } from '@/runtime/orca-away/orca-away-status'
import { botTarget, callBotRpc, type BotOnHost } from './bot-hosts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'

type BotGroupReplyMethod =
  | 'bots.groups.newThread'
  | 'bots.groups.read'
  | 'bots.groups.renameThread'
  | 'bots.groups.update'

/**
 * A group call whose answer carries the group. The host stores `local` for its own groups, which
 * on a paired server names this computer instead, so the answer is stamped with the host it came
 * from and every later call about the group goes back there.
 */
export async function callBotGroupRpc<Method extends BotGroupReplyMethod>(
  host: BotOnHost,
  method: Method,
  params: RpcSendParams<Method>
): Promise<RpcResultByMethod[Method]> {
  const result = await callBotRpc(host, method, params)
  return { ...result, group: stampBotGroupHost(host.hostId, result.group) }
}

/** Posts to a room. If Orca stops before answering, the message's id gets the answer once it is back:
 *  the room returns the post it already holds, or takes it then. A window that leaves before that
 *  runs `handBack`. */
export async function sendBotGroupMessage(
  host: BotOnHost,
  params: RpcSendParams<'bots.groups.send'>,
  handBack: () => void
): Promise<BotGroupMessage> {
  try {
    for (let returned = true; ;) {
      try {
        return (await callBotRpc(host, 'bots.groups.send', params)).message
      } catch (error) {
        if (!returned || !isBackendUnavailableError(error)) {
          throw error
        }
        window.addEventListener('pagehide', handBack)
        returned = await waitForOrca()
      }
    }
  } finally {
    window.removeEventListener('pagehide', handBack)
  }
}

/** Makes a group once, even when the host's reply is lost. */
export async function createBotGroup(host: BotOnHost, roster: object): Promise<BotGroup> {
  const { group } = await callRememberedRuntimeWrite<RpcResultByMethod['bots.groups.create']>(
    botTarget(host),
    'bots.groups.create',
    roster
  )
  return stampBotGroupHost(host.hostId, group)
}
