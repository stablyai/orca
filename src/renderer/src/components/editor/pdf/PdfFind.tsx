import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useCallback, useEffect, useState } from 'react'
import { ChevronUp, ChevronDown, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { EventBus } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getFindRequestQuery } from '@/lib/text-search/find-query-bounds'

type PdfFindProps = {
  isOpen: boolean
  onClose: () => void
  eventBusRef: React.RefObject<InstanceType<typeof EventBus> | null>
}

export default function PdfFind({
  isOpen,
  onClose,
  eventBusRef
}: PdfFindProps): React.JSX.Element | null {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [activeMatch, setActiveMatch] = useState(0)
  const [totalMatches, setTotalMatches] = useState(0)
  const requestQuery = getFindRequestQuery(query)

  const dispatchFind = useCallback(
    (type: string, findPrevious = false): void => {
      const eventBus = eventBusRef.current
      if (!eventBus || !requestQuery) {
        return
      }
      eventBus.dispatch('find', {
        source: null,
        type,
        query: requestQuery,
        highlightAll: true,
        caseSensitive: false,
        entireWord: false,
        findPrevious
      })
    },
    [eventBusRef, requestQuery]
  )

  const findNext = useCallback(() => {
    if (requestQuery) {
      dispatchFind('again', false)
    }
  }, [requestQuery, dispatchFind])

  const findPrevious = useCallback(() => {
    if (requestQuery) {
      dispatchFind('again', true)
    }
  }, [requestQuery, dispatchFind])

  const handleInputRef = useCallback((input: HTMLInputElement | null) => {
    if (!input) {
      return
    }
    input.focus()
    input.select()
  }, [])

  // Subscribe before dispatching: PDF.js can report cached counts synchronously.
  useEffect(() => {
    const eventBus = eventBusRef.current
    if (!eventBus || !isOpen) {
      return
    }
    const handleMatchesCount = (evt: {
      matchesCount: { current: number; total: number }
    }): void => {
      setActiveMatch(evt.matchesCount.current)
      setTotalMatches(evt.matchesCount.total)
    }
    eventBus.on('updatefindmatchescount', handleMatchesCount)
    // Navigation and zero-result searches report counts on the control-state event.
    eventBus.on('updatefindcontrolstate', handleMatchesCount)
    return () => {
      eventBus.off('updatefindmatchescount', handleMatchesCount)
      eventBus.off('updatefindcontrolstate', handleMatchesCount)
    }
  }, [eventBusRef, isOpen])

  useEffect(() => {
    if (!isOpen) {
      return
    }
    if (!requestQuery) {
      const eventBus = eventBusRef.current
      if (eventBus) {
        eventBus.dispatch('findbarclose', { source: null })
      }
      return
    }
    dispatchFind('')
  }, [requestQuery, isOpen, dispatchFind, eventBusRef])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      e.stopPropagation()
      // IME Escape cancels a candidate; keep it from closing the find bar.
      if (e.key === 'Escape' && !isImeOwnedKeyboardEvent(e)) {
        onClose()
      }
    },
    [onClose]
  )

  // Why: stepping only from the input leaves Enter on a focused bar button to its native click.
  const handleInputKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter' || isImeOwnedKeyboardEvent(e)) {
        return
      }
      if (e.shiftKey) {
        findPrevious()
      } else {
        findNext()
      }
    },
    [findNext, findPrevious]
  )

  // Reset before the next commit so reopening the same query cannot flash stale counts.
  if ((!isOpen || !requestQuery) && (activeMatch !== 0 || totalMatches !== 0)) {
    setActiveMatch(0)
    setTotalMatches(0)
  }

  if (!isOpen) {
    return null
  }

  return (
    <div
      className="absolute top-2 right-2 z-50 flex items-center justify-end gap-1 rounded-lg border border-border bg-popover/95 px-2 py-1 text-popover-foreground shadow-floating backdrop-blur-sm"
      style={{ width: 300, maxWidth: 'calc(100% - 16px)' }}
      onKeyDown={handleKeyDown}
    >
      <ImeInput
        ref={handleInputRef}
        onKeyDown={handleInputKeyDown}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t('auto.components.editor.PdfFind.2fc3ba0ea8', 'Find in page...')}
        className="min-w-0 flex-1 border-none bg-transparent text-sm text-popover-foreground outline-none placeholder:text-muted-foreground"
      />
      {query ? (
        <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
          {totalMatches > 0
            ? t('auto.components.editor.PdfFind.db56fcd6d2', '{{value0}} of {{value1}}', {
                value0: activeMatch,
                value1: totalMatches
              })
            : t('auto.components.editor.PdfFind.d080ab37d6', 'No matches')}
        </span>
      ) : null}
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={findPrevious}
        className="shrink-0"
        title={t('auto.components.editor.PdfFind.30de726ad0', 'Previous match')}
      >
        <ChevronUp size={14} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={findNext}
        className="shrink-0"
        title={t('auto.components.editor.PdfFind.eeba2547a1', 'Next match')}
      >
        <ChevronDown size={14} />
      </Button>
      <div className="mx-0.5 h-4 w-px bg-border" />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        onClick={onClose}
        className="shrink-0"
        title={t('auto.components.editor.PdfFind.cd65b1d6b0', 'Close')}
      >
        <X size={14} />
      </Button>
    </div>
  )
}
