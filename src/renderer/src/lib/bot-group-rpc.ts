import type { BotGroup, BotGroupMessage } from '#shared/bots/groups/bot-group'
import { stampBotGroupHost } from './bot-group-catalog-snapshot'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import { isBackendUnavailableError } from '@/runtime/hosts/wsl/wsl-distro-running-signal'
import { waitForOrca } from '@/runtime/orca-away/orca-away-status'
import { withIndependentNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-addition'
import { journalUnconfirmed } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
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

type SentBotGroupDraft = {
  scope: string
  draft: ReturnType<typeof readNativeChatComposerDraft>
}
const waitingDrafts = new Set<SentBotGroupDraft>()

/** All rooms' words in one save: each save rewrites every kept draft. */
function returnWaitingDrafts(): void {
  for (const { scope, draft } of waitingDrafts) {
    const box = withIndependentNativeChatComposerDraft(readNativeChatComposerDraft(scope), draft)
    updateNativeChatComposerDraft(scope, { ...box, owner: draft.owner }, 'deferred')
  }
  journalUnconfirmed()
}

/** Posts to a room. If Orca stops before answering, the message's id gets the answer once it is back:
 *  the room returns the post it already holds, or takes it then. A window that leaves before that
 *  puts `sent` back in its box, and only the person sends it again. */
export async function sendBotGroupMessage(
  host: BotOnHost,
  params: RpcSendParams<'bots.groups.send'>,
  sent?: SentBotGroupDraft
): Promise<BotGroupMessage> {
  try {
    for (let returned = true; ;) {
      try {
        return (await callBotRpc(host, 'bots.groups.send', params)).message
      } catch (error) {
        if (!returned || !isBackendUnavailableError(error)) {
          throw error
        }
        if (sent) {
          waitingDrafts.add(sent)
          window.addEventListener('pagehide', returnWaitingDrafts)
        }
        returned = await waitForOrca()
      }
    }
  } finally {
    if (sent && waitingDrafts.delete(sent) && waitingDrafts.size === 0) {
      window.removeEventListener('pagehide', returnWaitingDrafts)
    }
  }
}

/** Makes a group once, even when the host's reply is lost. */
export async function createBotGroup(
  host: BotOnHost,
  roster: Omit<RpcSendParams<'bots.groups.create'>, 'clientWriteId'>
): Promise<BotGroup> {
  const { group } = await callRememberedRuntimeWrite<RpcResultByMethod['bots.groups.create']>(
    botTarget(host),
    'bots.groups.create',
    roster
  )
  return stampBotGroupHost(host.hostId, group)
}
