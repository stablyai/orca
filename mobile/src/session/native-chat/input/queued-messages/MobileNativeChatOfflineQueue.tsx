import { Copy } from 'lucide-react-native'
import { Alert } from 'react-native'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { useContext, useMemo } from 'react'
import { isBotGroupMemberSession } from '../../../../../../src/shared/bots/groups/bot-group'
import { queuedMessageCardLine } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'
import type { MobileNativeChatOfflineQueue as Queue } from '../../composer/delivery/use-mobile-native-chat-offline-sends'
import { MobileNativeChatQueuedMessages } from './MobileNativeChatQueuedMessages'
import { MobileNativeChatNoticeContext } from '../../transcript/notices/mobile-native-chat-notice-context'

const PAUSED = { reason: 'failed' } as const

/** Messages sent while the desktop was out, drawn as today's queued box: they go when it's back. */
export function MobileNativeChatOfflineQueue({
  queue,
  agent,
  sessionId
}: {
  queue: Queue
  agent?: string | null
  sessionId: string | null
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const { hostName } = useContext(MobileNativeChatNoticeContext)
  const { ready } = queue
  const { offline } = queue.composerLock
  const member = isBotGroupMemberSession(sessionId)
  const cards = useMemo(() => {
    let prior = agent ?? undefined
    let pausedAhead = false
    const built: MobileQueuedMessageCard[] = []
    for (const send of queue.sends) {
      const switchesTo =
        send.targetSelection?.agent && send.targetSelection.agent !== prior
          ? send.targetSelection.agent
          : undefined
      prior = send.targetSelection?.agent ?? prior
      // A message on its way leaves the box; it comes back paused only if it didn't go.
      if (send.sending) {
        continue
      }
      const behindPaused = pausedAhead
      if (send.paused) {
        pausedAhead = true
      }
      const images = send.images.map((image) => ({
        type: 'image-ref' as const,
        path: image.path
      }))
      const line = queuedMessageCardLine({ text: send.text, images })
      const blockedByReply = queue.sends.some(
        (ahead) => ahead.sessionId && ahead.sessionId === send.sessionId && ahead.seq < send.seq
      )
      const outOfSession = Boolean(send.sessionId && send.sessionId !== sessionId)
      const caption = member
        ? t('chat.offlineQueue.member', 'Send this message in the group chat.')
        : outOfSession
          ? t('components.native-chat.reply.unavailable', 'Reply unavailable')
          : send.paused === 'unconfirmed'
            ? t(
                'chat.offlineQueue.replyUnconfirmed',
                'Reply may already have been sent. Check the chat before retrying.'
              )
            : send.paused === 'failed'
              ? t('chat.offlineQueue.failed', "Couldn't send — tap Send to retry")
              : send.paused === 'closed'
                ? t('chat.offlineQueue.closed', 'Not sent before Orca closed')
                : send.paused
                  ? t('chat.queuedMessages.pausedState', 'Paused')
                  : behindPaused
                    ? t('chat.offlineQueue.behind', 'Waiting — a message ahead needs attention')
                    : switchesTo
                      ? t('session.queuedMessageCardRow.switchesTo', 'Switches to {{agent}}', {
                          agent: mobileTuiAgentLabel(switchesTo)
                        })
                      : offline
                        ? hostName
                          ? t('chat.offlineQueue.waitingFor', 'Sends when {{host}} is back', {
                              host: hostName
                            })
                          : t('chat.offlineQueue.waiting', 'Sends when the desktop is back')
                        : null
      built.push({
        messageId: send.id,
        position: built.length,
        text: send.text,
        ...(images.length > 0 ? { images } : {}),
        ...(!member && switchesTo ? { switchesTo } : {}),
        state: 'waiting',
        hold: send.paused ? 'paused' : 'turn',
        // Its own Send can't reach the desktop yet.
        ...(!member && ready && !outOfSession && !blockedByReply
          ? {}
          : { waitsForAgent: true as const }),
        ...(send.sessionId ? { notEditable: true as const } : {}),
        // Goals are commands and use a different submission path.
        ...(send.goal ? { command: true as const } : {}),
        line: line.trim() ? line : send.files.map((file) => file.name).join(', '),
        needsAttention:
          member ||
          send.paused === 'failed' ||
          send.paused === 'edit' ||
          send.paused === 'unconfirmed',
        caption
      })
    }
    return built
  }, [agent, hostName, member, offline, queue.sends, ready, sessionId, t])
  if (cards.length === 0) {
    return null
  }
  return (
    <MobileNativeChatQueuedMessages
      cards={cards}
      unsentCopy={
        member
          ? (text) => ({
              id: 'copyMessage',
              label: t('chat.message.copyMessage', 'Copy message'),
              icon: Copy,
              onPress: () =>
                void clipboard
                  .writeText(text)
                  .catch(() => Alert.alert(t('chat.messageActionsSheet.copyFailed', 'Copy failed')))
            })
          : undefined
      }
      onDelete={(id) => queue.remove([id])}
      onClearAll={queue.remove}
      clearable
      onEdit={queue.edit}
      editor={queue.editor && { ...queue.editor, sessionId }}
      {...(!member && {
        onSend: queue.sendNow,
        pause: cards.some((card) => card.hold === 'paused') ? PAUSED : null,
        onResume: queue.resume
      })}
    />
  )
}
