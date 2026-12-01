import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import './native-chat-find.css'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatFind } from './use-native-chat-find'
import {
  useNativeChatFindMatches,
  type NativeChatFindExtraTarget
} from './use-native-chat-find-matches'
import { useNativeChatHostFind } from './use-native-chat-host-find'

export function NativeChatFindBar({
  find,
  isVisible
}: {
  find: NativeChatFind
  isVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const {
    query,
    setQuery,
    close,
    rootRef,
    barRef,
    inputRef,
    takeOpenFocus,
    revealMatch,
    revealEntry
  } = find
  // A bar restored with its chat doesn't jump to a match: the reader's place comes back instead.
  const [restoredQuery] = useState(() => (find.isOpenedHere() ? null : query))
  const [extraSelection, setExtraSelection] = useState<{
    query: string
    index: number
    navigationId: number
  } | null>(null)
  const host = useNativeChatHostFind({
    search: find.search,
    query,
    isVisible,
    restoredQuery,
    rootRef
  })
  const activeExtra = extraSelection?.query === query ? extraSelection : null
  const hostZeroSettled = host.mode === 'host' && !host.pending && host.totalMatches === 0
  const extraTarget = useMemo<NativeChatFindExtraTarget | null | undefined>(() => {
    if (host.mode !== 'host') {
      return undefined
    }
    if (activeExtra) {
      return { index: activeExtra.index, navigationId: activeExtra.navigationId }
    }
    if (hostZeroSettled) {
      return { index: 0, navigationId: 0, restoreOnly: query === restoredQuery }
    }
    return null
  }, [activeExtra, host.mode, hostZeroSettled, query, restoredQuery])
  const hasQuery = query.trim().length > 0
  const searchQuery = hasQuery ? query : ''
  const page = useNativeChatFindMatches({
    rootRef,
    barRef,
    query: searchQuery,
    isVisible,
    revealMatch,
    restoredQuery,
    ...(host.mode === 'host'
      ? {
          target: host.target,
          extraTarget,
          hostTotalMatches: host.pending ? undefined : host.totalMatches,
          revealEntry
        }
      : {})
  })
  const hostCount = host.mode === 'host' ? host.totalMatches : 0
  const extraCount = host.mode === 'host' ? page.extraMatchCount : 0
  const effectiveExtraIndex =
    host.mode !== 'host' || extraCount === 0
      ? null
      : activeExtra
        ? Math.min(activeExtra.index, extraCount - 1)
        : hostCount === 0
          ? 0
          : null
  const selectExtra = useCallback(
    (index: number) => {
      setExtraSelection((previous) => ({
        query,
        index,
        navigationId: (previous?.navigationId ?? 0) + 1
      }))
    },
    [query]
  )
  const stepMerged = useCallback(
    (delta: 1 | -1) => {
      if (host.mode !== 'host') {
        page.step(delta)
        return
      }
      if (hostCount + extraCount === 0) {
        return
      }
      if (hostCount === 0) {
        const base = effectiveExtraIndex ?? 0
        selectExtra((((base + delta) % extraCount) + extraCount) % extraCount)
        return
      }
      if (extraCount === 0) {
        setExtraSelection(null)
        host.step(delta)
        return
      }
      if (effectiveExtraIndex === null) {
        if (delta === 1 && host.activeIndex === hostCount - 1) {
          selectExtra(0)
          return
        }
        if (delta === -1 && host.activeIndex === 0) {
          selectExtra(extraCount - 1)
          return
        }
        host.step(delta)
        return
      }
      const nextExtra = effectiveExtraIndex + delta
      if (nextExtra >= 0 && nextExtra < extraCount) {
        selectExtra(nextExtra)
        return
      }
      setExtraSelection(null)
      host.selectIndex(nextExtra >= extraCount ? 0 : hostCount - 1)
    },
    [effectiveExtraIndex, extraCount, host, hostCount, page, selectExtra]
  )
  const matchCount = host.mode === 'host' ? hostCount + extraCount : page.matchCount
  const activeIndex =
    host.mode === 'host'
      ? effectiveExtraIndex !== null
        ? hostCount + effectiveExtraIndex
        : host.activeIndex
      : page.activeIndex
  const step = host.mode === 'host' ? stepMerged : page.step
  const pending = host.mode === 'host' && host.pending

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

  const status =
    pending || !hasQuery
      ? ''
      : matchCount === 0
        ? t('components.native-chat.find.noResults', 'No results')
        : `${activeIndex + 1}/${matchCount}`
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
      className="absolute top-[calc(var(--native-chat-find-top-inset,0px)+var(--spacing)*2)] right-4 z-20 flex w-85 max-w-[calc(100%-2rem)] items-center gap-1 rounded-lg border border-border bg-popover/95 px-2 py-1 text-popover-foreground shadow-floating backdrop-blur-sm"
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
        className="shrink-0 whitespace-nowrap px-1 text-xs tabular-nums text-muted-foreground"
      >
        {status}
      </span>
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={() => step(-1)}
        disabled={matchCount === 0}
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
        disabled={matchCount === 0}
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
