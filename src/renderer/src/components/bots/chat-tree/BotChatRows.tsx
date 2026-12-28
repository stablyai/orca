// The Chats tab's rows, with an automation's older runs behind one line under its newest.
import { useLayoutEffect, useRef, useState } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotChatTreeChat } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import {
  botChatOlderRunsLabel,
  botChatRunKeys,
  type BotChatSearchHit
} from '../../../../../shared/bots/chat-tree/bot-chat-tree-view'
import { BotFoldChevron } from '../sidebar/BotFoldChevron'

export function BotChatRows({
  hits,
  renderChat
}: {
  hits: readonly BotChatSearchHit[]
  renderChat: (chat: BotChatTreeChat, underNewerRun: boolean) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(() => new Set())
  const [keysOf] = useState(botChatRunKeys)
  const keys = keysOf(hits)
  const focusedChat = useRef<string | null>(null)
  const lines = useRef(new Map<string, HTMLButtonElement | null>())
  // A focused row that just folded away leaves the focus to the line that stands for it.
  useLayoutEffect(() => {
    const behind = hits.find(({ olderRuns }) =>
      olderRuns?.chats.some((chat) => chat.chatId === focusedChat.current)
    )
    if (behind?.olderRuns && document.activeElement === document.body) {
      lines.current.get(behind.chat.chatId)?.focus({ preventScroll: true })
      focusedChat.current = null
    }
  }, [hits])
  // Every row is a sibling under its chat's key, so a run moving behind a newer one keeps its element.
  const row = (chat: BotChatTreeChat, older: boolean): React.JSX.Element => (
    <div
      key={chat.chatId}
      data-older-run={older || undefined}
      className="data-older-run:pl-2.5 [&[data-older-run]:not(:has(+[data-older-run]))]:mb-2"
      onFocus={() => (focusedChat.current = chat.chatId)}
      onBlur={() => (focusedChat.current = null)}
    >
      {renderChat(chat, older)}
    </div>
  )
  return (
    <>
      {hits.flatMap(({ chat, olderRuns }) => {
        if (!olderRuns) {
          return [row(chat, false)]
        }
        const key = keys.get(chat.chatId) ?? chat.chatId
        const open = openRuns.has(key)
        const label = botChatOlderRunsLabel(t, olderRuns.chats.length)
        const unread = !open && olderRuns.unread
        return [
          row(chat, false),
          <button
            key={key}
            ref={(button) => void lines.current.set(chat.chatId, button)}
            type="button"
            aria-expanded={open}
            aria-label={unread ? `${label} · ${t('bots.chats.unread', 'Unread')}` : undefined}
            className={cn(
              '-mt-1 mb-1 flex h-6 w-full cursor-pointer items-center gap-1 rounded-md pr-2 pl-8 text-2xs hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none',
              unread ? 'font-semibold text-foreground' : 'text-muted-foreground'
            )}
            onClick={() =>
              setOpenRuns(
                new Set(open ? [...openRuns].filter((id) => id !== key) : [...openRuns, key])
              )
            }
          >
            <span className="min-w-0 truncate">{label}</span>
            <BotFoldChevron open={open} className="size-3" />
          </button>,
          <Collapse key={`${key}:runs`} open={open}>
            <div className="flex flex-col">{olderRuns.chats.map((run) => row(run, true))}</div>
          </Collapse>
        ]
      })}
    </>
  )
}
