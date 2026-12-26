import { useContext, useEffect, useRef, useState } from 'react'
import './native-chat-find.css'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatFind } from './use-native-chat-find'
import { useNativeChatHostFind } from './use-native-chat-host-find'
import { NativeChatHostFindContext } from './native-chat-host-find'
import { nativeChatFindQuery } from './native-chat-find-query'

export function NativeChatFindBar({
  find,
  isVisible
}: {
  find: NativeChatFind
  isVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { query, setQuery, close, rootRef, barRef, inputRef, takeOpenFocus, revealMatch } = find
  const searchQuery = nativeChatFindQuery(query)
  const host = useContext(NativeChatHostFindContext)
  // Local Find keeps the reader in place when opened with a retained query.
  const [initialQuery] = useState(() => (host && find.isOpenedHere?.() ? null : searchQuery))
  const { matchCount, activeIndex, step, incomplete, drawnOnly } = useNativeChatHostFind({
    host,
    revealRow: find.revealRow,
    rootRef,
    barRef,
    query: searchQuery,
    isVisible,
    revealMatch,
    restoredQuery: initialQuery
  })

  const opened = useRef(false)
  useEffect(() => {
    if (opened.current) {
      return
    }
    opened.current = true
    if (!takeOpenFocus()) {
      return
    }
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [inputRef, takeOpenFocus])

  const hasMatches = matchCount > 0 || drawnOnly
  let status = `${activeIndex < 0 && matchCount > 0 ? '—' : activeIndex + 1}/${matchCount}`
  if (incomplete) {
    status = t('components.native-chat.find.incomplete', 'Chat search incomplete')
  } else if (drawnOnly) {
    status = matchCount
      ? t('components.native-chat.find.inViewWithTotal', 'In view · {{total}} in text', {
          total: matchCount
        })
      : t('components.native-chat.find.inView', 'In view')
  } else if (searchQuery && !hasMatches) {
    status = t('components.native-chat.find.noResults', 'No results')
  }
  const previousLabel = t('components.native-chat.find.previousMatch', 'Previous match')
  const nextLabel = t('components.native-chat.find.nextMatch', 'Next match')
  const closeLabel = t('components.native-chat.find.close', 'Close')

  return (
    <div
      ref={barRef}
      role="search"
      // The chat sends clicks on its plain surface to the composer; the bar's are its own.
      data-native-chat-typing-redirect-ignore="true"
      data-native-chat-find-bar="true"
      className="@container/find absolute top-[calc(var(--native-chat-find-top-inset,0px)+var(--spacing)*2)] right-4 z-20 flex w-85 max-w-[calc(100%-2rem)] flex-wrap items-center gap-1 rounded-lg border border-border bg-popover/95 px-2 py-1 text-popover-foreground shadow-floating backdrop-blur-sm"
      onMouseDown={(event) => {
        // A press on the count or padding keeps typing in the find input.
        if (!(event.target instanceof Element) || !event.target.closest('button, input')) {
          event.preventDefault()
          inputRef.current?.focus()
        }
      }}
      onKeyDown={(event) => {
        // Buttons keep their own Enter (Previous, Close); only the input steps.
        if (event.key === 'Enter' && event.target === inputRef.current) {
          event.preventDefault()
          step(event.shiftKey ? -1 : 1)
        }
      }}
    >
      <ImeInput
        ref={inputRef}
        type="text"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('components.native-chat.find.label', 'Find in chat')}
        aria-label={t('components.native-chat.find.label', 'Find in chat')}
        className="min-w-0 flex-1 border-none bg-transparent text-sm text-popover-foreground outline-none placeholder:text-muted-foreground"
      />
      <span
        aria-live="polite"
        className="min-w-0 max-w-[55%] px-1 text-xs tabular-nums text-muted-foreground [overflow-wrap:anywhere] @max-[20rem]/find:order-last @max-[20rem]/find:max-w-none @max-[20rem]/find:basis-full @max-[20rem]/find:text-right"
      >
        {status}
        {drawnOnly && activeIndex >= 0 ? (
          <span className="sr-only"> #{activeIndex + 1}</span>
        ) : null}
      </span>
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => step(-1)}
        disabled={!hasMatches}
        className="shrink-0"
        title={previousLabel}
        aria-label={previousLabel}
      >
        <ChevronUp size={14} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => step(1)}
        disabled={!hasMatches}
        className="shrink-0"
        title={nextLabel}
        aria-label={nextLabel}
      >
        <ChevronDown size={14} />
      </Button>
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={close}
        className="shrink-0"
        title={closeLabel}
        aria-label={closeLabel}
      >
        <X size={14} />
      </Button>
    </div>
  )
}
