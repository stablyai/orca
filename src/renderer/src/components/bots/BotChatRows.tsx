// The Chats tab's rows, with an automation's older runs behind one line under its newest.
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { BotChatTreeChat } from '../../../../shared/bots/bot-chat-tree'
import {
  botChatOlderRunsLabel,
  botChatRunKeys,
  type BotChatSearchHit
} from '../../../../shared/bots/bot-chat-tree-view'
import { BotFoldChevron } from './BotFoldChevron'

export function BotChatsHeading({ title }: { title: string }): React.JSX.Element {
  return (
    <div
      role="heading"
      aria-level={3}
      className="px-2 pt-2.5 pb-1 text-xs font-medium text-muted-foreground"
    >
      {title}
    </div>
  )
}

export function BotChatRows({
  pinned,
  hits,
  searching,
  renderChat
}: {
  /** Listed above the rest, each group then under its heading. */
  pinned: readonly BotChatSearchHit[]
  hits: readonly BotChatSearchHit[]
  searching: boolean
  renderChat: (chat: BotChatTreeChat, underNewerRun: boolean) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [openRuns, setOpenRuns] = useState<ReadonlySet<string>>(() => new Set())
  const [keysOf] = useState(botChatRunKeys)
  const keys = keysOf(hits)
  const focusedChat = useRef<string | null>(null)
  const lines = useRef(new Map<string, HTMLButtonElement | null>())
  const rows = useRef(new Map<string, HTMLDivElement | null>())
  const listed = useRef<string[]>([])
  // A focused row that just folded away leaves the focus to the line that stands for it, and one that
  // left the list (unpinned past the shown page, or deleted) to the row now in its place.
  useLayoutEffect(() => {
    const before = listed.current
    listed.current = [...pinned, ...hits].map(({ chat }) => chat.chatId)
    const lost = before.indexOf(focusedChat.current ?? '')
    const behind = hits.find(({ olderRuns }) =>
      olderRuns?.chats.some((chat) => chat.chatId === focusedChat.current)
    )
    if (behind?.olderRuns && document.activeElement === document.body) {
      lines.current.get(behind.chat.chatId)?.focus({ preventScroll: true })
      focusedChat.current = null
    } else if (
      lost !== -1 &&
      !listed.current.includes(before[lost]!) &&
      document.activeElement === document.body
    ) {
      const next = before.slice(lost).find((id) => listed.current.includes(id))
      const row = rows.current.get(next ?? listed.current.at(-1) ?? '')
      row?.querySelector('button')?.focus({ preventScroll: true })
    }
  }, [pinned, hits])
  // Every row is a sibling under its chat's key, so a run moving behind a newer one, or a chat into
  // Pinned, keeps its element (and the focus).
  const row = (chat: BotChatTreeChat, older: boolean): React.JSX.Element => (
    <div
      key={chat.chatId}
      ref={(element) => void rows.current.set(chat.chatId, element)}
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
      {[...pinned, ...hits].flatMap(({ chat, olderRuns }, index) => {
        const first = [row(chat, false)]
        if (index === pinned.length && (searching || pinned.length > 0)) {
          first.unshift(<BotChatsHeading key="chats" title={t('bots.chats.title', 'Chats')} />)
        } else if (index === 0 && pinned.length > 0) {
          first.unshift(<BotChatsHeading key="pinned" title={t('bots.chats.pinned', 'Pinned')} />)
        }
        if (!olderRuns) {
          return first
        }
        const key = keys.get(chat.chatId) ?? chat.chatId
        const open = openRuns.has(key)
        const label = botChatOlderRunsLabel(t, olderRuns.chats.length)
        const unread = !open && olderRuns.unread
        return [
          ...first,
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
          ...(open ? olderRuns.chats.map((run) => row(run, true)) : [])
        ]
      })}
    </>
  )
}
