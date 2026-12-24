// A bot pill's ⌄: the bot's chats in a list at the pill, the current one checked. Picking one changes
// the pill (the default-routing option makes it the bot alone); Esc or a click elsewhere changes nothing.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronDown, Search } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useTranslate } from '@/i18n/use-translate'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import type {
  NativeChatBotChatPicker,
  NativeChatMentionChat
} from '../../native-chat-mention-chats'
import {
  NativeChatMentionChatList,
  nativeChatMentionChatOptions
} from '../pickers/NativeChatMentionChatList'

function focusChooser(node: HTMLInputElement | HTMLDivElement | null): void {
  node?.focus({ preventScroll: true })
}

export function NativeChatBotChatChooser({
  picker,
  botId,
  chatId,
  open,
  onOpenChange,
  onPick,
  label,
  children
}: {
  picker: NativeChatBotChatPicker
  botId: string
  /** The pill's chat; empty for the bot alone. */
  chatId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onPick: (chat: NativeChatMentionChat) => void
  /** "Change chat" on a chat pill, "Choose chat" on the bot alone. */
  label: string
  /** The pill, given its ⌄ to hold at its end. */
  children: (toggle: ReactNode) => ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const listboxId = `native-chat-chat-chooser-${useId().replaceAll(':', '')}`
  // Null until an arrow moves it: the current chat, once the list has it.
  const [moved, setMoved] = useState<string | null>(null)
  const activeItemRef = useRef<HTMLButtonElement | null>(null)
  const [filter, setFilter] = useState('')
  const { view } = picker
  useEffect(() => {
    if (!open) {
      return
    }
    view(botId)
    return () => view(null)
  }, [open, view, botId])
  const shown = open && picker.shown?.botId === botId ? picker.shown : null
  const chats = shown?.chats.status === 'ready' ? shown.chats.chats : []
  const searching = chats.length > 5
  const searchLabel = t('components.native-chat.composer.searchBotChats', 'Search chats')
  const query = searching ? filter : ''
  const options = shown ? nativeChatMentionChatOptions(shown, query) : []
  // A plain pill selects the bot's default route, even when the filter hides it.
  const checkedId = chatId || chats.find((chat) => chat.plain)?.id || null
  const targetId = moved ?? checkedId
  const selectedIndex = options.findIndex((chat) => chat.id === targetId)
  const activeIndex = selectedIndex === -1 ? 0 : selectedIndex
  const activeChat = options[activeIndex]
  const activeId = activeChat ? `${listboxId}-option-${activeIndex}` : undefined
  const reset = (): void => {
    setMoved(null)
    setFilter('')
  }
  const choose = (chat: NativeChatMentionChat): void => {
    reset()
    onPick(chat)
  }
  const openChange = (next: boolean): void => {
    reset()
    onOpenChange(next)
  }
  useEffect(() => {
    activeItemRef.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    // Retry, Shift+Tab, chords and the input method keep their own keys.
    if (
      event.target !== event.currentTarget ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      isImeOwnedKeyboardEvent(event)
    ) {
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (options.length > 0) {
        const step = event.key === 'ArrowDown' ? 1 : -1
        setMoved(options[(activeIndex + step + options.length) % options.length].id)
      }
    } else if (activeChat && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault()
      choose(activeChat)
    }
  }

  return (
    <Popover open={open} onOpenChange={openChange}>
      <PopoverAnchor asChild>
        <span className="inline-flex max-w-full">
          {children(
            <button
              type="button"
              aria-label={label}
              title={label}
              aria-expanded={open}
              aria-haspopup="listbox"
              // The editor keeps its caret; the click alone opens or closes the list.
              onMouseDown={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onClick={(event) => {
                event.stopPropagation()
                openChange(!open)
              }}
              className="-mr-1 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full hover:bg-accent hover:text-accent-foreground"
            >
              <ChevronDown aria-hidden className="size-3" />
            </button>
          )}
        </span>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        side="top"
        tone="panel"
        className="flex max-h-(--radix-popover-content-available-height) w-72 max-w-(--radix-popover-content-available-width) flex-col"
        // The search field, or the list for a few chats, takes focus on mount.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {searching ? (
          <div className="relative mx-2 mt-2 mb-1 shrink-0">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={open ? focusChooser : undefined}
              density="compact"
              inset="leadingIcon"
              role="combobox"
              aria-expanded
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-activedescendant={activeId}
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={filter}
              onChange={(event) => {
                setFilter(event.currentTarget.value)
                setMoved(null)
              }}
              onKeyDown={onKeyDown}
            />
          </div>
        ) : null}
        <div
          id={listboxId}
          role="listbox"
          tabIndex={-1}
          aria-label={label}
          aria-activedescendant={searching ? undefined : activeId}
          className="scrollbar-sleek max-h-72 overflow-x-hidden overflow-y-auto bg-panel-surface p-1 outline-none"
          ref={open && !searching ? focusChooser : undefined}
          onKeyDown={onKeyDown}
        >
          {shown ? (
            <NativeChatMentionChatList
              shown={shown}
              filter={query}
              activeIndex={activeIndex}
              listboxId={listboxId}
              checkedId={checkedId}
              activeItemRef={activeItemRef}
              onPick={choose}
              onRetry={() => {
                document.getElementById(listboxId)?.focus({ preventScroll: true })
                picker.retry()
              }}
            />
          ) : (
            <span className="sr-only">
              {t('components.native-chat.composer.chooseChat', 'Choose chat')}
            </span>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
