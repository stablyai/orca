import { useContext, useLayoutEffect, useState, type RefObject } from 'react'
import { botMentionOffersChat, botMentionTokens } from '#shared/bots/turns/bot-mention-context'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { mentionLead } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { readBotMentionChats } from '@/components/bots/chats/bot-mention-chats-read'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  NativeChatBotChatPickerContext,
  NativeChatBotChatRoomContext
} from '../../native-chat-room-context'
import type { NativeChatComposerProps } from '../native-chat-composer-types'
import type { NativeChatComposerInput } from './native-chat-composer-input'

type DropOptions = Pick<
  NativeChatComposerProps,
  'room' | 'inputOwnedByCard' | 'structuredTransport'
> & {
  inputRef: RefObject<NativeChatComposerInput | null>
  isComposing: () => boolean
  disabled: boolean
  draftScopeKey: string
  setNotice: (text: string) => void
}

export function useBotMentionDrop({
  inputRef,
  isComposing,
  room: group,
  inputOwnedByCard,
  structuredTransport,
  disabled,
  draftScopeKey,
  setNotice
}: DropOptions) {
  const t = useTranslate()
  const sessionId =
    group || inputOwnedByCard || disabled ? undefined : structuredTransport?.sessionId
  const room = useContext(NativeChatBotChatRoomContext)
  const picker = useContext(NativeChatBotChatPickerContext)
  const [pending, setPending] = useState<AbortController | null>(null)
  useLayoutEffect(() => () => pending?.abort(), [pending, sessionId, draftScopeKey])
  const resolve = useLatestHandler((caller: string, bot: BotRef, chatId?: string) => {
    const input = inputRef.current
    if (caller !== sessionId || !room || !input || input.disabled || isComposing()) {
      return
    }
    const key = botRefKey(bot)
    const member = room.mentions.find((item) => item.key === key)
    if (!member || member.unavailable || member.dimmed) {
      return
    }
    const token = room.token?.(key)
    const [target] = token ? botMentionTokens(token) : []
    if (!token || !target || target.id !== bot.id) {
      return
    }
    const local = !target.server && !target.client
    // A specific chat is local to the composer's host, even when two hosts use the same bot id.
    if (chatId !== undefined) {
      if (!local || !picker?.offers(bot.id) || !chatId || chatId === sessionId) {
        return
      }
    } else if (local && picker?.selfId === bot.id) {
      return
    }
    return { token, picker }
  })

  const insertBotMention = useLatestHandler(async (bot: BotRef, chatId?: string) => {
    const input = inputRef.current
    if (!input?.insertMention || !sessionId) {
      return
    }
    const target = resolve(sessionId, bot, chatId)
    if (!target) {
      return
    }
    let { token } = target
    pending?.abort()
    input.focus()
    const text = input.value
    const start = input.selectionStart
    const at = input.selectionEnd ?? text.length
    if (chatId !== undefined) {
      // Hold Send only for this drop. A slow or unreachable host must not strand the draft.
      const request = new AbortController()
      setPending(request)
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)])
      document.activeElement?.addEventListener('blur', () => request.abort(), { signal })
      const result = await waitForPromiseWithSignal(
        readBotMentionChats(bot, sessionId),
        signal
      ).catch(() => null)
      const cancelled = request.signal.aborted
      setPending((active) => (active === request ? null : active))
      const current = resolve(sessionId, bot, chatId)
      if (
        cancelled ||
        inputRef.current !== input ||
        input.value !== text ||
        input.selectionStart !== start ||
        input.selectionEnd !== at ||
        !input.contains?.(document.activeElement) ||
        current?.token !== token
      ) {
        return
      }
      const row = result?.chats.find((item) => item.id === chatId)
      if (!row || !botMentionOffersChat(row) || !current.picker) {
        setNotice(
          t('components.native-chat.composer.mentionUnavailable', "Can't send to this chat")
        )
        return
      }
      const picked = current.picker.token(bot.id, { id: row.id, plain: row.home })
      if (picked !== token && botMentionTokens(picked)[0]?.chatId !== chatId) {
        return
      }
      token = picked
    }
    input.insertMention(at, at, token, undefined, mentionLead(text, at))
    input.scrollCaretIntoView?.()
  })
  return { insertBotMention, cancelDrop: pending ? () => pending.abort() : undefined }
}
