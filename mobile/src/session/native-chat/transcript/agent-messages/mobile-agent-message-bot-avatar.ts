import { useCallback, useContext, useRef, useSyncExternalStore } from 'react'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import {
  isFolderSenderWorkspace,
  isLocalBotSender,
  senderBotMark,
  resolveSameHostSenderBot
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-sender-bot'
import {
  mobileBotAvatarSource,
  type MobileBotAvatarSource
} from '../../../../bots/host-bot-row-facts'
import { readHostBotIndex, subscribeHostBots } from '../../../../bots/host-bot-store'
import {
  MobileAgentMessageContext,
  type createMobileAgentMessageSource
} from './mobile-agent-message-context'

type Sender = AgentMessageSource['senders'][number]
type MessageSource = ReturnType<typeof createMobileAgentMessageSource>
const noopSubscribe = () => () => {}

function sameAvatarSource(
  a: MobileBotAvatarSource | null,
  b: MobileBotAvatarSource | null
): boolean {
  if (a === b || !a || !b || a.kind !== b.kind) {
    return a === b
  }
  switch (a.kind) {
    case 'mascot':
      return b.kind === 'mascot' && a.id === b.id && a.color === b.color && a.outfit === b.outfit
    case 'image':
      return b.kind === 'image' && a.uri === b.uri
    case 'upload':
      return (
        b.kind === 'upload' &&
        a.hostKey === b.hostKey &&
        a.botId === b.botId &&
        a.avatar === b.avatar &&
        a.text === b.text
      )
    case 'text':
      return b.kind === 'text' && a.text === b.text
  }
}

function botTarget(source: MessageSource, sender: Sender, dispatchId?: string) {
  const located = source.locatedWorktree(sender, dispatchId)
  if (
    !isLocalBotSender(sender, located?.startedChat) ||
    (!sender.bot && !isFolderSenderWorkspace(located?.worktreeId))
  ) {
    return null
  }
  const host = located?.host ?? source.hostKey
  return host ? { host, worktreeId: located?.worktreeId, startedChat: located?.startedChat } : null
}

export function useMobileAgentMessageBotAvatar(
  sender: Sender | undefined,
  dispatchId?: string
): MobileBotAvatarSource | null {
  const source = useContext(MobileAgentMessageContext)
  const candidate = sender && ((!sender.bot && !!dispatchId) || isLocalBotSender(sender))
  const cached = useRef<MobileBotAvatarSource | null>(null)
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!candidate || !source) {
        return noopSubscribe()
      }
      let stopBots: (() => void) | undefined
      const syncBotsSubscription = () => {
        const needs = botTarget(source, sender, dispatchId)
        if (needs && !stopBots) {
          stopBots = subscribeHostBots(notify)
        } else if (!needs && stopBots) {
          stopBots()
          stopBots = undefined
        }
      }
      syncBotsSubscription()
      const stopSender = source.subscribeFor(sender, dispatchId, () => {
        syncBotsSubscription()
        notify()
      })
      return () => {
        stopBots?.()
        stopSender()
      }
    },
    [candidate, sender, source, dispatchId]
  )
  const read = useCallback(() => {
    const target = candidate && source ? botTarget(source, sender, dispatchId) : null
    const bot = target
      ? resolveSameHostSenderBot(
          sender,
          readHostBotIndex(target.host),
          target.worktreeId,
          target.startedChat
        )
      : null
    const next = senderBotMark<MobileBotAvatarSource>(
      sender,
      bot && target ? mobileBotAvatarSource(bot, target.host) : null,
      mobileBotAvatarSource
    )
    if (!sameAvatarSource(cached.current, next)) {
      cached.current = next
    }
    return cached.current
  }, [candidate, source, sender, dispatchId])
  return useSyncExternalStore(subscribe, read, read)
}
