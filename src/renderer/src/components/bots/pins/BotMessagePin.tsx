import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { Pin, PinOff } from 'lucide-react'
import { toast } from 'sonner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Bot } from '../../../../../shared/bot-types'
import { useTranslate } from '@/i18n/use-translate'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import type { NativeChatReplySource } from '../../native-chat/composer/reply/native-chat-reply-context'
import { useHomePinsKey, useHomePins, savePin } from './home-pins'

type Scope = { storageKey: string; sessionId: string; ids: Set<string> }
const MessagePins = createContext<Scope | null>(null)

export function BotPinScope({
  bot,
  sessionId,
  children
}: {
  bot: Bot | null
  sessionId: string
  children: ReactNode
}) {
  const key = useHomePinsKey(bot)
  const shared = useSharedBotHostOf(bot?.hostId ?? LOCAL_EXECUTION_HOST_ID)
  const storageKey = shared ? null : key
  const pins = useHomePins(storageKey)
  const value = useMemo(() => {
    if (!storageKey || !pins) {
      return null
    }
    const ids = new Set<string>()
    for (const p of pins) {
      if (p.sessionId === sessionId) {
        ids.add(p.messageId)
      }
    }
    return { storageKey, sessionId, ids }
  }, [storageKey, sessionId, pins])
  return <MessagePins.Provider value={value}>{children}</MessagePins.Provider>
}

export function BotMessagePin({
  source,
  menu = false
}: {
  source: NativeChatReplySource
  menu?: boolean
}) {
  const scope = useContext(MessagePins)
  const t = useTranslate()
  if (!scope || !source.messageId) {
    return null
  }
  const { storageKey, ids, sessionId } = scope
  const pinned = ids.has(source.messageId)
  const Icon = pinned ? PinOff : Pin
  const label = pinned ? t('bots.pins.unpin', 'Unpin') : t('bots.pins.pin', 'Pin to Home')
  const toggle = (): void => {
    const title =
      Array.from(source.text.trimStart().slice(0, 100).split('\n', 1)[0] ?? '')
        .slice(0, 48)
        .join('') || t('bots.pins.message', 'Message')
    if (savePin(storageKey, { messageId: source.messageId, sessionId, title }, pinned)) {
      toast.success(
        pinned ? t('bots.pins.removed', 'Unpinned') : t('bots.pins.added', 'Pinned to Home')
      )
    }
  }
  if (menu) {
    return (
      <DropdownMenuItem onSelect={toggle}>
        <Icon />
        {label}
      </DropdownMenuItem>
    )
  }
  return (
    <Button
      type="button"
      variant="ghost-muted-inset"
      size="icon-xs"
      className="[[data-native-chat-subagent-view]_&]:hidden"
      onClick={toggle}
      aria-label={label}
      title={label}
    >
      <Icon className="size-3.5" />
    </Button>
  )
}
