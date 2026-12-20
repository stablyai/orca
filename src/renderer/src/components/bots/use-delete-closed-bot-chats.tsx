import { useContext, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import type { OrcaChatDeleteResult } from '../../../../shared/agent-session/chat-deletion/orca-chat-delete'
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'

export function canSelectClosedBotChat(chat: BotChatTreeChat): boolean {
  return (
    chat.closed &&
    Boolean(chat.closedDeleteSessionIds?.length) &&
    !chat.tab &&
    !chat.run &&
    !chat.homeOf &&
    (chat.origin === 'side' || chat.origin === 'automation') &&
    chat.live === 'idle' &&
    chat.runningTotal === 0
  )
}

export function useDeleteClosedBotChats(bot: Bot): {
  available: boolean
  busy: boolean
  remove: (chats: readonly BotChatTreeChat[]) => Promise<string[] | null>
} {
  const t = useTranslate()
  const confirm = useContext(ConfirmationDialogContext)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const remove = async (chats: readonly BotChatTreeChat[]): Promise<string[] | null> => {
    const target = ipcOrRuntimeTargetForHostId(bot.hostId)
    if (!confirm || !target || bot.shareViewer || running.current || chats.length === 0) {
      return null
    }
    const pairingRevision =
      target.kind === 'environment'
        ? getRuntimeEnvironmentRevision(target.environmentId)
        : undefined
    if (target.kind === 'environment' && pairingRevision === undefined) {
      toast.error(t('bots.chats.bulkUnavailable', "Couldn't reach the bot's host."))
      return null
    }
    const selection = chats.flatMap((chat) =>
      canSelectClosedBotChat(chat) && chat.closedDeleteSessionIds
        ? [{ chat, sessionIds: [...chat.closedDeleteSessionIds] }]
        : []
    )
    if (selection.length === 0) {
      return null
    }
    running.current = true
    setBusy(true)
    const deleted: string[] = []
    try {
      const confirmed = await confirm({
        title: t('bots.chats.bulkConfirmTitle', 'Delete selected chats?'),
        description: t(
          'bots.chats.bulkConfirmBody',
          'Removes the selected closed chats from {{bot}}. This can’t be undone. Chats that changed, reopened, or are still in use are skipped.',
          { bot: bot.name }
        ),
        details: (
          <ul className="scrollbar-sleek max-h-40 list-disc space-y-1 overflow-y-auto pl-5">
            {selection.map(({ chat }) => (
              <li key={chat.chatId} className="break-words">
                {chat.title || t('bots.chats.untitled', 'New chat')}
              </li>
            ))}
          </ul>
        ),
        confirmLabel: t('bots.chats.bulkDelete', 'Delete selected'),
        confirmVariant: 'destructive'
      })
      if (!confirmed) {
        return null
      }
      for (const { chat, sessionIds } of selection) {
        try {
          const result = await callStructuredAgentSession<OrcaChatDeleteResult>(
            target,
            'agentSession.delete',
            { sessionId: chat.chatId, closedBotChat: { botId: bot.id, sessionIds } },
            pairingRevision === undefined
              ? {}
              : { expectedEnvironmentPairingRevision: pairingRevision }
          )
          if (result.outcome === 'deleted' || result.reason === 'not-found') {
            deleted.push(chat.chatId)
          }
        } catch {
          // A transport or compatibility failure is not proof of deletion. Keep this row selected.
        }
      }
      const message = t(
        'bots.chats.bulkResult',
        'Removed: {{removed}} · Not confirmed: {{remaining}}',
        {
          removed: deleted.length,
          remaining: selection.length - deleted.length
        }
      )
      if (deleted.length < selection.length) {
        toast.warning(message)
      } else {
        toast.success(message)
      }
      return deleted
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return { available: confirm !== null, busy, remove }
}
