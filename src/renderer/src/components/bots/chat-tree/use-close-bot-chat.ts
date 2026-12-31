// Close a bot's side chat from its row menu, invoking the same `bots.chats.close` RPC as the CLI.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { useAppStore } from '@/store'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { Bot } from '#shared/bot-types'
import { BOT_CHAT_CLOSE_RUNTIME_CAPABILITY } from '#shared/bots/chats/bot-chat-row'
import {
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { useBotHostLabel } from '../hosts/use-bot-host-label'

const closingChats = new Set<string>()

function runtimeEnvironmentOf(hostId: ExecutionHostId): string | null {
  const host = parseRoutableExecutionHostId(hostId)
  return host?.kind === 'runtime' ? host.environmentId : null
}

function hostUpdateReason(hostLabel: string, t: Translate = translate): string {
  return t('bots.chats.closeUpdateHost', 'Update {{host}} to close chats', { host: hostLabel })
}

/** Why the host can't close chats from this window: an older paired server. */
export function useBotChatCloseHostReason(hostId: ExecutionHostId): string | null {
  const t = useTranslate()
  const environmentId = runtimeEnvironmentOf(hostId)
  const label = useBotHostLabel(hostId)
  const lacksClose = useRuntimeHostStatusSelector(environmentId, (entry) => {
    const capabilities = environmentId ? lastVerifiedRuntimeStatus(entry)?.capabilities : null
    return capabilities ? !capabilities.includes(BOT_CHAT_CLOSE_RUNTIME_CAPABILITY) : false
  })
  return lacksClose ? hostUpdateReason(label ?? hostId, t) : null
}

/** Closes one of the owner's side chats on its host while keeping its history in Chats. */
export async function closeBotChat(bot: Bot, chatId: string): Promise<void> {
  const key = `${bot.hostId}\u0000${chatId}`
  if (closingChats.has(key)) {
    return
  }
  closingChats.add(key)
  try {
    const environmentId = runtimeEnvironmentOf(bot.hostId)
    if (
      environmentId &&
      !(await runtimeEnvironmentSupportsCapability(
        environmentId,
        BOT_CHAT_CLOSE_RUNTIME_CAPABILITY
      ).catch(() => true))
    ) {
      const hostLabel = selectExecutionHostDisplayLabel(useAppStore.getState(), bot.hostId)
      toast.error(hostUpdateReason(hostLabel))
      return
    }
    const result = await callBotRpc(bot, 'bots.chats.close', {
      bot: bot.id,
      chatIds: [chatId]
    })
    const outcome = result.chats[0]
    if (!outcome) {
      toast.error(translate('bots.chats.closeFailed', "Couldn't close the chat"))
      return
    }
    switch (outcome.status) {
      case 'closed':
        toast.success(
          translate('bots.chats.closedToast', 'Chat closed. Reopen it anytime from Chats.')
        )
        break
      case 'tab-closed':
        toast.success(
          translate(
            'bots.chats.tabClosedToast',
            'Tab closed. The bot still answers in this thread.'
          )
        )
        break
      case 'already-closed':
        break
      case 'refused':
        toast.error(translate('bots.chats.closeRefused', "Couldn't close chat"), {
          description: outcome.reason
        })
        break
    }
  } catch {
    toast.error(translate('bots.chats.closeFailed', "Couldn't close the chat"))
  } finally {
    closingChats.delete(key)
  }
}
