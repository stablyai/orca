import { useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, X } from 'lucide-react'
import type { editor } from 'monaco-editor'
import { withoutByteOrderMark } from '#shared/text/byte-order-mark'
import { escapeRegex } from '#shared/text/regex-escaping'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { getFindRequestQuery } from '@/lib/text-search/find-query-bounds'
import { IpynbToolbarButton } from '../cells/IpynbCellToolbar'
import { getIpynbCellKey } from './ipynb-source-drafts'
import { hasIpynbSourceDraft } from './useIpynbDocumentEditing'

export type IpynbMatch = { key: string; start: number; end: number }

function indexNotebookMatches(
  notebook: ParsedIpynb | null,
  drafts: Record<string, string>,
  query: string | null
) {
  const cells: { key: string; source: string; first: number }[] = []
  const literal = escapeRegex(query ?? '')
  let count = 0
  if (notebook && literal) {
    // Keep one entry per matching cell, even for a one-character query in a large notebook.
    const pattern = new RegExp(literal, 'giu')
    for (const [i, cell] of notebook.cells.entries()) {
      const key = getIpynbCellKey(cell, i)
      // Monaco's text offsets exclude the leading byte order mark.
      const source = withoutByteOrderMark(
        hasIpynbSourceDraft(drafts, key) ? drafts[key] : cell.source
      )
      const first = count
      while (pattern.test(source)) {
        count++
      }
      if (first < count) {
        cells.push({ key, source, first })
      }
    }
  }
  function matchAt(index: number): IpynbMatch | null {
    const cell = cells.findLast(({ first }) => first <= index)
    if (!cell || !query) {
      return null
    }
    const pattern = new RegExp(literal, 'giu')
    let current = cell.first
    while (pattern.test(cell.source)) {
      if (current === index) {
        return { key: cell.key, start: pattern.lastIndex - query.length, end: pattern.lastIndex }
      }
      current++
    }
    return null
  }
  return { count, matchAt }
}

export function useIpynbFind(notebook: ParsedIpynb | null, drafts: Record<string, string>) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState<string | null>(null)
  const [selected, setSelected] = useState(0)
  const [revealRequest, setRevealRequest] = useState(0)
  const request = getFindRequestQuery(query ?? '')
  const { count, matchAt } = useMemo(
    () => indexNotebookMatches(notebook, drafts, request),
    [notebook, drafts, request]
  )
  const index = Math.min(selected, Math.max(0, count - 1))
  // A wrap to the only result should reveal it again after the user scrolled away.
  const resumeReveal = (): void => setRevealRequest((previous) => previous + 1)
  const match = useMemo(
    () => (revealRequest ? matchAt(index) : null),
    [revealRequest, index, matchAt]
  )

  const changeQuery = (value: string): void => {
    setQuery(value)
    setSelected(0)
  }

  return {
    inputRef,
    query,
    tooLong: request === null,
    count,
    index,
    match,
    handleShortcut(
      event: React.KeyboardEvent<HTMLDivElement>,
      cellEditor: editor.IStandaloneCodeEditor | null
    ) {
      const { target } = event
      if (
        !(target instanceof Node) ||
        !event.currentTarget.contains(target) ||
        isImeOwnedKeyboardEvent(event)
      ) {
        return
      }
      if (cellEditor?.getContainerDomNode().contains(target)) {
        setQuery(null)
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) {
        return
      }
      if (query === null) {
        changeQuery('')
      } else {
        inputRef.current?.focus({ preventScroll: true })
        inputRef.current?.select()
      }
    },
    close: () => setQuery(null),
    resumeReveal,
    suspendReveal: () => setRevealRequest(0),
    changeQuery,
    move(step: -1 | 1) {
      if (count) {
        setSelected((index + step + count) % count)
        resumeReveal()
      }
    }
  }
}

export function IpynbFindBar({
  find,
  onClose
}: {
  find: ReturnType<typeof useIpynbFind>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { inputRef, query, count, index, tooLong, changeQuery, resumeReveal, move } = find
  const label = t('editor.notebook.find.label', 'Find in notebook')
  return (
    <div
      role="search"
      aria-label={label}
      className="flex items-center justify-end gap-1 border-b border-border bg-background px-3 py-1 text-foreground"
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <Input
        ref={inputRef}
        autoFocus
        density="compact"
        focusFeedback="border"
        className="w-56"
        aria-label={label}
        placeholder={label}
        value={query ?? ''}
        onFocus={resumeReveal}
        onChange={(event) => changeQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            move(event.shiftKey ? -1 : 1)
          }
        }}
      />
      <span
        role="status"
        className="min-w-14 px-1 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums"
      >
        {tooLong
          ? t('editor.notebook.find.tooLong', 'Shorten search')
          : count
            ? `${index + 1}/${count}`
            : query && t('editor.notebook.find.noResults', 'No results')}
      </span>
      <IpynbToolbarButton
        label={t('editor.notebook.find.previous', 'Previous match')}
        disabled={!count}
        onClick={() => move(-1)}
      >
        <ChevronUp className="size-3.5" />
      </IpynbToolbarButton>
      <IpynbToolbarButton
        label={t('editor.notebook.find.next', 'Next match')}
        disabled={!count}
        onClick={() => move(1)}
      >
        <ChevronDown className="size-3.5" />
      </IpynbToolbarButton>
      <IpynbToolbarButton label={t('editor.notebook.find.close', 'Close search')} onClick={onClose}>
        <X className="size-3.5" />
      </IpynbToolbarButton>
    </div>
  )
}
