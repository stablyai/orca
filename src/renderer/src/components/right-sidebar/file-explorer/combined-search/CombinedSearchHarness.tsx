import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getRuntimeFileSearchRejectedField } from '@/runtime/files/search/runtime-file-search-bounds'
import { ROOT, PATHS, searchText, FixtureTree } from './combined-search-fixture-workspace'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import {
  getTextSearchTimeoutMessage,
  getTextSearchTooLongMessage
} from '../content-search/useFileSearchRunner'
import { buildSearchRows } from '../content-search/search-rows'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { CombinedSearchResults } from './CombinedSearchResults'
import { CombinedSearchStrip } from './CombinedSearchStrip'
import {
  COMBINED_SEARCH_LISTBOX_ID,
  createCombinedSearchRows,
  findSelectableCombinedSearchIndex,
  getCombinedSearchOptionId,
  type CombinedSearchRow
} from './combined-search-rows'
import {
  findNameMatches,
  NAME_MATCH_PREVIEW_LIMIT,
  prepareFolderMatchCandidates,
  prepareNameMatchCandidates,
  type NameMatch
} from './name-match-results'
import { useCombinedSearchNavigation } from './use-combined-search-navigation'
import type { NameMatchRowActions } from './use-name-match-row-actions'

const noop = (): void => {}
const CANDIDATES = prepareNameMatchCandidates(PATHS, ROOT)
const FOLDER_CANDIDATES = prepareFolderMatchCandidates(CANDIDATES, [], ROOT)
const ROW_ACTIONS: NameMatchRowActions = {
  open: noop,
  revealFolder: noop,
  copyPaths: noop,
  startNew: noop,
  startRename: noop,
  duplicate: noop,
  requestDelete: noop,
  dragStart: noop,
  deleteShortcutLabel: '⌘⌫',
  connectionId: null,
  runtimeDownloadContext: null
}

type TextOutcome = 'live' | 'capped' | 'timeout-local' | 'timeout-paired' | 'error'
const PENDING_MS = 700
const LONG_ERROR_DETAIL =
  "Error invoking remote method 'fs:search': ripgrep exited with code 2 (permission denied while scanning /workspace/packages/core/private/secrets)"

/** Drives the real field, row model, keyboard model and list over an in-memory repo; no IPC. */
export function CombinedSearchHarness({
  initialQuery,
  initialInclude = '',
  initialExclude = '',
  cappedNames = false,
  textUnavailable = false,
  initialLatched = false,
  stayPending = false,
  nameQuerySkipped = false,
  scopeLabel,
  textOutcome = 'live'
}: {
  initialQuery: string
  initialInclude?: string
  initialExclude?: string
  /** Simulates a capped listing whose rows all fall outside the view. */
  cappedNames?: boolean
  /** Simulates a workspace whose text scan is skipped (two hosts publish it). */
  textUnavailable?: boolean
  /** Opens as if Search text, Find, or a search seed already asked for file contents. */
  initialLatched?: boolean
  /** Keeps the text scan running, to show the Searching row. */
  stayPending?: boolean
  /** Simulates a name query too large to list. */
  nameQuerySkipped?: boolean
  scopeLabel?: string
  /** Simulates a scan that hit the local time limit or the paired request deadline. */
  textOutcome?: TextOutcome
}): React.JSX.Element {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(initialQuery)
  const [editGeneration, setEditGeneration] = useState(0)
  const [latched, setLatched] = useState(initialLatched)
  const [scans, setScans] = useState(0)
  const [pending, setPending] = useState(stayPending)
  const pendingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (pendingTimerRef.current) {
        clearTimeout(pendingTimerRef.current)
      }
    },
    []
  )
  const startScan = useCallback(() => {
    setScans((count) => count + 1)
    setPending(true)
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current)
    }
    if (!stayPending) {
      pendingTimerRef.current = setTimeout(() => setPending(false), PENDING_MS)
    }
  }, [stayPending])
  const [showAllQuery, setShowAllQuery] = useState<string | null>(null)
  const [showAllFoldersQuery, setShowAllFoldersQuery] = useState<string | null>(null)
  const [options, setOptions] = useState({ caseSensitive: false, wholeWord: false, regex: false })
  const [filters, setFilters] = useState({
    includePattern: initialInclude,
    excludePattern: initialExclude
  })
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [opened, setOpened] = useState('')
  const hasQuery = query.trim().length > 0
  const names = useMemo(
    () =>
      hasQuery
        ? findNameMatches({
            candidates: CANDIDATES,
            query,
            worktreePath: ROOT,
            displayRootPath: scopeLabel ? `${ROOT}/${scopeLabel}` : ROOT,
            showDotfiles: false,
            limit: showAllQuery === query ? null : NAME_MATCH_PREVIEW_LIMIT
          })
        : null,
    [hasQuery, query, scopeLabel, showAllQuery]
  )
  const folders = useMemo(
    () =>
      hasQuery && !nameQuerySkipped && !cappedNames
        ? findNameMatches({
            candidates: FOLDER_CANDIDATES,
            query,
            worktreePath: ROOT,
            displayRootPath: scopeLabel ? `${ROOT}/${scopeLabel}` : ROOT,
            showDotfiles: false,
            limit: showAllFoldersQuery === query ? null : NAME_MATCH_PREVIEW_LIMIT,
            kind: 'folder'
          })
        : null,
    [cappedNames, hasQuery, nameQuerySkipped, query, scopeLabel, showAllFoldersQuery]
  )
  const canSearchText = query.trim().length >= 2
  const textActive = latched && canSearchText
  const text = useMemo(() => {
    if (textOutcome === 'timeout-local') {
      return { files: [], totalMatches: 0, truncated: true } satisfies SearchResult
    }
    const result = searchText(query, options.caseSensitive, options.wholeWord, options.regex)
    return result && textOutcome === 'capped'
      ? { ...result, totalMatches: 1000, truncated: true }
      : result
  }, [options, query, textOutcome])
  const unavailable = textUnavailable ? t('fileSearch.unavailable', 'Not available here') : null
  const rejectedField = getRuntimeFileSearchRejectedField({ query, ...filters })
  const notice = rejectedField ? getTextSearchTooLongMessage(rejectedField) : null
  const timedOut = textOutcome === 'timeout-paired'
  const failed = textOutcome === 'error'
  const settled = textActive && !pending
  const model = useMemo(
    () =>
      createCombinedSearchRows({
        names: nameQuerySkipped
          ? { total: 0, matches: [] }
          : cappedNames
            ? { total: 0, matches: [], truncated: true }
            : names,
        folders,
        nameQuerySkipped,
        textIntent: textActive,
        canSearchText,
        textResult:
          settled && !cappedNames && !notice && !timedOut && !failed && !unavailable ? text : null,
        textRows:
          settled && !notice && !timedOut && !failed && !unavailable
            ? buildSearchRows(text, collapsed)
            : [],
        textPending: textActive && pending,
        textError: settled
          ? timedOut
            ? { kind: 'deadline', message: getTextSearchTimeoutMessage() }
            : failed
              ? LONG_ERROR_DETAIL
              : unavailable && { kind: 'unavailable', message: unavailable }
          : null,
        textNotice: settled ? notice : null
      }),
    [
      canSearchText,
      cappedNames,
      collapsed,
      failed,
      folders,
      nameQuerySkipped,
      names,
      notice,
      unavailable,
      pending,
      settled,
      text,
      textActive,
      timedOut
    ]
  )
  const retireLatch = useCallback(() => {
    setLatched(false)
    setPending(false)
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current)
      pendingTimerRef.current = null
    }
  }, [])
  const clearQuery = useCallback(() => {
    setQuery('')
    retireLatch()
    setEditGeneration((generation) => generation + 1)
  }, [retireLatch])
  const onSearchText = useCallback(() => {
    if (!canSearchText || pending || notice) {
      return
    }
    setLatched(true)
    startScan()
  }, [canSearchText, notice, pending, startScan])
  const onQueryChange = useCallback(
    (value: string) => {
      setEditGeneration((generation) => generation + 1)
      setQuery(value)
      retireLatch()
    },
    [retireLatch]
  )
  const rerunAfterOptionChange = (): void => {
    if (textActive) {
      startScan()
    }
  }
  const openRow = useCallback(
    (row: CombinedSearchRow) => {
      if (row.type === 'name' || row.type === 'folder') {
        setOpened(row.match.relativePath)
      } else if (row.type === 'show-all') {
        if (row.section === 'folders') {
          setShowAllFoldersQuery(query)
        } else {
          setShowAllQuery(query)
        }
      } else if (row.type === 'search-text') {
        onSearchText()
      } else if (row.type === 'match') {
        setOpened(`${row.fileResult.relativePath}:${row.match.line}`)
      } else if (row.type === 'file') {
        const path = row.fileResult.filePath
        setCollapsed((current) => {
          const next = new Set(current)
          if (!next.delete(path)) {
            next.add(path)
          }
          return next
        })
      }
    },
    [onSearchText, query]
  )
  const hasOptions = findSelectableCombinedSearchIndex(model, 0, 1) !== -1
  const { activeIndex, activateRow, handleKeyDown } = useCombinedSearchNavigation({
    query,
    canSearchText,
    editGeneration,
    model,
    namesLoading: false,
    inputRef,
    clearQuery,
    retireLatch,
    openRow,
    onSearchText
  })
  const toNode = useCallback(
    (match: NameMatch): TreeNode => ({
      name: match.name,
      path: `${ROOT}/${match.relativePath}`,
      relativePath: match.relativePath,
      isDirectory: false,
      depth: match.relativePath.split('/').length - 1
    }),
    []
  )

  return (
    <div
      className="flex h-[460px] flex-col bg-sidebar text-foreground"
      data-opened={opened}
      data-text-scans={scans}
      data-text-latched={latched ? 'true' : 'false'}
    >
      <CombinedSearchStrip
        inputRef={inputRef}
        worktreeId={null}
        field={{
          query,
          loading: false,
          caseSensitive: options.caseSensitive,
          wholeWord: options.wholeWord,
          useRegex: options.regex,
          activeDescendantId:
            hasQuery && activeIndex !== -1 ? getCombinedSearchOptionId(activeIndex) : undefined,
          expanded: hasQuery && hasOptions,
          onQueryChange,
          onKeyDown: handleKeyDown,
          onClear: clearQuery,
          onLeave: () => {
            if (!query.trim()) {
              retireLatch()
            }
          },
          onSearchText,
          onToggleCaseSensitive: () => {
            setOptions((current) => ({ ...current, caseSensitive: !current.caseSensitive }))
            rerunAfterOptionChange()
          },
          onToggleWholeWord: () => {
            setOptions((current) => ({ ...current, wholeWord: !current.wholeWord }))
            rerunAfterOptionChange()
          },
          onToggleRegex: () => {
            setOptions((current) => ({ ...current, regex: !current.regex }))
            rerunAfterOptionChange()
          }
        }}
        filters={{
          ...filters,
          onIncludeChange: (includePattern) => {
            setFilters((current) => ({ ...current, includePattern }))
            rerunAfterOptionChange()
          },
          onExcludeChange: (excludePattern) => {
            setFilters((current) => ({ ...current, excludePattern }))
            rerunAfterOptionChange()
          }
        }}
      />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div className="h-full" inert={hasQuery}>
          <FixtureTree />
        </div>
        {hasQuery ? (
          <div className="absolute inset-0 flex min-h-0 flex-col bg-sidebar">
            <CombinedSearchResults
              query={query}
              nameQuery={query}
              scopeLabel={scopeLabel}
              model={model}
              activeIndex={activeIndex}
              listboxId={hasOptions ? COMBINED_SEARCH_LISTBOX_ID : undefined}
              onActivateRow={activateRow}
              announcement={null}
              announcementRevision={undefined}
              announcementWorktreeId={null}
              rowActions={ROW_ACTIONS}
              toNode={toNode}
              workspaceId={null}
              onFocusLost={() => inputRef.current?.focus()}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}
