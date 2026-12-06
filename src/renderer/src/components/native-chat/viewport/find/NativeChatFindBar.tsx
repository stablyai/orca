import { useContext, useEffect, useRef, useState } from 'react'
import './native-chat-find.css'
import { NativeChatFindBarView } from './NativeChatFindBarView'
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
  const { matchCount, activeIndex, step, incomplete } = useNativeChatHostFind({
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

  const status = incomplete
    ? t('components.native-chat.find.incomplete', 'Chat search incomplete')
    : searchQuery && matchCount === 0
      ? t('components.native-chat.find.noResults', 'No results')
      : `${activeIndex + 1}/${matchCount}`

  return (
    <NativeChatFindBarView
      barRef={barRef}
      inputRef={inputRef}
      className="absolute top-[calc(var(--native-chat-find-top-inset,0px)+var(--spacing)*2)] right-4 z-20 w-85 max-w-[calc(100%-2rem)]"
      label={t('components.native-chat.find.label', 'Find in chat')}
      query={query}
      onQueryChange={setQuery}
      status={status}
      canStep={matchCount > 0}
      onStep={step}
      onClose={close}
    />
  )
}
