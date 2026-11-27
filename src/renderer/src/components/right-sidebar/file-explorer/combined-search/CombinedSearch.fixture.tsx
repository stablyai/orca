import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type {
  SearchFileResult,
  SearchResult
} from '../../../../../../shared/file-search/code-search-types'
import { buildSearchRows } from '../content-search/search-rows'
import type { TreeNode } from '../tree/file-explorer-types'
import { CombinedSearchResults } from './CombinedSearchResults'
import { CombinedSearchStrip } from './CombinedSearchStrip'
import {
  createCombinedSearchRows,
  getCombinedSearchOptionId,
  type CombinedSearchRow
} from './combined-search-rows'
import { findNameMatches, NAME_MATCH_PREVIEW_LIMIT, type NameMatch } from './name-match-results'
import { useCombinedSearchNavigation } from './use-combined-search-navigation'
import type { NameMatchRowActions } from './use-name-match-row-actions'

const ROOT = '/fixture/lumen-shop'
const CORPUS: [string, string[]][] = [
  ['src/cart/cartStore.ts', ['export const useCartStore = create((set) => ({', '  items: [],']],
  [
    'src/cart/CartDrawer.tsx',
    [
      'export function CartDrawer({ open }: Props) {',
      '  const items = useCartStore((s) => s.items)',
      '  return <Sheet title="Your cart">'
    ]
  ],
  ['src/cart/useCart.ts', ['export function useCart() {']],
  ['src/cart/cartTotals.ts', ['export function cartTotals(subtotal: number, tax: number) {']],
  ['src/cart/CartBadge.tsx', ['export const CartBadge = ({ count }) => <Badge>{count}</Badge>']],
  [
    'src/cart/cart.test.ts',
    ["describe('cart', () => {", "  it('adds an item to the cart', () => {"]
  ],
  ['public/icons/cart-icon.svg', ['<svg viewBox="0 0 24 24">']],
  ['public/favicon.ico', []],
  [
    'src/billing/reconciliation/monthly-ledger-reconciliation-report-generator.ts',
    ['export function generateReconciliationReport(ledger: Ledger) {']
  ],
  ['src/checkout/subtotal.ts', ['export const subtotal = (items: Item[]) => items.length']],
  ['package.json', ['  "name": "lumen-shop",']],
  ['README.md', ['# Lumen shop']]
]
for (let n = 1; n <= 300; n += 1) {
  const id = String(n).padStart(3, '0')
  CORPUS.push([
    `src/i18n/generated/strings-${id}.ts`,
    [0, 1, 2, 3].map((k) => `export const STRING_${id}_${k} = t('key.${id}.${k}')`)
  ])
}
const PATHS = CORPUS.map(([path]) => path)
const TREE: [string, boolean][] = [
  ['public', true],
  ['src', true],
  ['package.json', false],
  ['README.md', false],
  ['tsconfig.json', false]
]

function searchText(query: string, caseSensitive: boolean, wholeWord: boolean, regex: boolean) {
  if (query.trim().length < 2) {
    return null
  }
  let source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (wholeWord) {
    source = `\\b(?:${source})\\b`
  }
  let pattern: RegExp
  try {
    pattern = new RegExp(source, caseSensitive ? '' : 'i')
  } catch {
    return { files: [], totalMatches: 0, truncated: false } satisfies SearchResult
  }
  const files: SearchFileResult[] = []
  let totalMatches = 0
  for (const [path, lines] of CORPUS) {
    const matches = lines.flatMap((lineContent, index) => {
      const hit = pattern.exec(lineContent)
      return hit
        ? [{ line: index + 1, column: hit.index + 1, matchLength: hit[0].length, lineContent }]
        : []
    })
    if (matches.length > 0) {
      totalMatches += matches.length
      files.push({ filePath: `${ROOT}/${path}`, relativePath: path, matches })
    }
  }
  return { files, totalMatches, truncated: false } satisfies SearchResult
}

function FixtureTree(): React.JSX.Element {
  return (
    <div className="py-2">
      {TREE.map(([name, isDir]) => (
        <div key={name} className="flex items-center gap-1 px-2 py-1 text-xs">
          {isDir ? (
            <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
          ) : (
            <span className="size-3 shrink-0" />
          )}
          {isDir ? (
            <FolderIcon
              folderPath={name}
              open={false}
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : (
            <FileTypeIcon filePath={name} className="size-3 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{name}</span>
        </div>
      ))}
    </div>
  )
}

const noop = (): void => {}
const ROW_ACTIONS: NameMatchRowActions = {
  open: noop,
  copyPaths: noop,
  startNew: noop,
  startRename: noop,
  duplicate: noop,
  requestDelete: noop,
  dragStart: noop,
  canOpenInOrcaBrowser: () => false,
  deleteShortcutLabel: '⌘⌫',
  connectionId: null,
  runtimeDownloadContext: null
}

type TextOutcome = 'live' | 'timeout-local' | 'timeout-paired'
const PENDING_MS = 700

/** Drives the real field, row model, keyboard model and list over an in-memory repo; no IPC. */
function CombinedSearchHarness({
  initialQuery,
  initialInclude = '',
  initialExclude = '',
  cappedNames = false,
  textUnavailable = false,
  initialLatched = false,
  stayPending = false,
  nameQuerySkipped = false,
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
  /** Simulates a scan that hit the local time limit or the paired request deadline. */
  textOutcome?: TextOutcome
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState(initialQuery)
  const [editGeneration, setEditGeneration] = useState(0)
  const [latched, setLatched] = useState(initialLatched)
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
    setPending(true)
    if (pendingTimerRef.current) {
      clearTimeout(pendingTimerRef.current)
    }
    if (!stayPending) {
      pendingTimerRef.current = setTimeout(() => setPending(false), PENDING_MS)
    }
  }, [stayPending])
  const [showAllQuery, setShowAllQuery] = useState<string | null>(null)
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
            relativePaths: PATHS,
            query,
            worktreePath: ROOT,
            displayRootPath: ROOT,
            showDotfiles: false,
            limit: showAllQuery === query ? null : NAME_MATCH_PREVIEW_LIMIT
          })
        : null,
    [hasQuery, query, showAllQuery]
  )
  const intent =
    latched ||
    options.caseSensitive ||
    options.wholeWord ||
    options.regex ||
    Boolean(filters.includePattern.trim() || filters.excludePattern.trim())
  const canSearchText = query.trim().length >= 2
  const textActive = intent && canSearchText
  const text = useMemo(() => {
    if (textOutcome === 'timeout-local') {
      return { files: [], totalMatches: 0, truncated: true } satisfies SearchResult
    }
    return searchText(query, options.caseSensitive, options.wholeWord, options.regex)
  }, [options, query, textOutcome])
  const settled = textActive && !pending
  const model = useMemo(
    () =>
      createCombinedSearchRows({
        names: nameQuerySkipped
          ? { total: 0, matches: [] }
          : cappedNames
            ? { total: 0, matches: [], truncated: true }
            : names,
        nameQuerySkipped,
        textIntent: textActive,
        canSearchText,
        textResult:
          !settled || cappedNames || textUnavailable || textOutcome === 'timeout-paired'
            ? null
            : text,
        textRows: settled ? buildSearchRows(text, collapsed) : [],
        textPending: textActive && pending,
        textError:
          settled && textOutcome === 'timeout-paired'
            ? 'Runtime request timed out before files.search completed'
            : null,
        textNotice: settled && textUnavailable ? 'Not available here' : null
      }),
    [
      canSearchText,
      cappedNames,
      collapsed,
      nameQuerySkipped,
      names,
      pending,
      settled,
      text,
      textActive,
      textOutcome,
      textUnavailable
    ]
  )
  const clearQuery = useCallback(() => {
    setQuery('')
    setLatched(false)
    setEditGeneration((generation) => generation + 1)
  }, [])
  const onSearchText = useCallback(() => {
    if (query.trim().length < 2) {
      return
    }
    setLatched(true)
    startScan()
  }, [query, startScan])
  const onQueryChange = useCallback(
    (value: string) => {
      setEditGeneration((generation) => generation + 1)
      setQuery(value)
      if (!value.trim()) {
        setLatched(false)
      } else if (intent && value.trim().length >= 2) {
        startScan()
      }
    },
    [intent, startScan]
  )
  const openRow = useCallback(
    (row: CombinedSearchRow) => {
      if (row.type === 'name') {
        setOpened(row.match.relativePath)
      } else if (row.type === 'show-all') {
        setShowAllQuery(query)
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
  const retireLatch = useCallback(() => setLatched(false), [])
  const { activeIndex, activateRow, handleKeyDown } = useCombinedSearchNavigation({
    query,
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
      data-text-latched={latched ? 'true' : 'false'}
    >
      <CombinedSearchStrip
        inputRef={inputRef}
        field={{
          query,
          loading: false,
          caseSensitive: options.caseSensitive,
          wholeWord: options.wholeWord,
          useRegex: options.regex,
          activeDescendantId:
            hasQuery && activeIndex !== -1 ? getCombinedSearchOptionId(activeIndex) : undefined,
          onQueryChange,
          onKeyDown: handleKeyDown,
          onClear: clearQuery,
          onLeave: () => {
            if (!query.trim()) {
              retireLatch()
            }
          },
          onSearchText,
          onToggleCaseSensitive: () =>
            setOptions((current) => ({ ...current, caseSensitive: !current.caseSensitive })),
          onToggleWholeWord: () =>
            setOptions((current) => ({ ...current, wholeWord: !current.wholeWord })),
          onToggleRegex: () => setOptions((current) => ({ ...current, regex: !current.regex }))
        }}
        filters={{
          ...filters,
          onIncludeChange: (includePattern) =>
            setFilters((current) => ({ ...current, includePattern })),
          onExcludeChange: (excludePattern) =>
            setFilters((current) => ({ ...current, excludePattern }))
        }}
      />
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <FixtureTree />
        {hasQuery ? (
          <div className="absolute inset-0 flex min-h-0 flex-col bg-sidebar">
            <CombinedSearchResults
              model={model}
              activeIndex={activeIndex}
              listboxId="file-explorer-combined-search-results"
              onActivateRow={activateRow}
              announcement={null}
              announcementRevision={undefined}
              announcementWorktreeId={null}
              rowActions={ROW_ACTIONS}
              toNode={toNode}
              workspaceId={null}
              onMenuClosed={() => inputRef.current?.focus()}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}

const focusField = (frame: HTMLElement): void => {
  frame.querySelector<HTMLInputElement>('input[role="combobox"]')?.focus()
}

export const empty = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="" />
})
export const emptyFocused = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="" />,
  interact: focusField
})
export const shortNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" />
})
export const shortWide = defineFixture({
  width: 420,
  render: () => <CombinedSearchHarness initialQuery="cart" />
})
export const oneHit = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="favicon" />
})
export const manyTextHits = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="const" />
})
export const longNamesNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="reconciliation" />
})
export const noResults = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="zebra42" />
})
export const filterActive = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="" initialInclude="src/**" />
})
export const shortMedium = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" />
})
export const refineNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="ts" cappedNames />
})
export const longFilterNarrow = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness
      initialQuery=""
      initialInclude="src/**"
      initialExclude="dist/**, node_modules/**"
    />
  )
})
export const textUnavailable = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" textUnavailable initialLatched />
})
export const textUnavailableNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" textUnavailable initialLatched />
})

// Explicit content intent: typing lists names, and text runs only once the user asks for it.
export const searchTextNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" />
})
export const noFilesNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="zebra42" />
})
export const oneChar = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="z" />
})
export const oneCharNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="z" />
})
export const searching = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched stayPending />
})
export const searchingNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched stayPending />
})
export const textResults = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched />
})
export const textResultsNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="cart" initialLatched />
})
export const namesNoTextMatches = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery="favicon" initialLatched />
})
export const namesNoTextMatchesNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery="favicon" initialLatched />
})
export const nameQueryTooLarge = defineFixture({
  width: 300,
  render: () => <CombinedSearchHarness initialQuery={'cart'.repeat(70)} nameQuerySkipped />
})
export const nameQueryTooLargeNarrow = defineFixture({
  width: 220,
  render: () => <CombinedSearchHarness initialQuery={'cart'.repeat(70)} nameQuerySkipped />
})
export const timeoutLocal = defineFixture({
  width: 300,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="timeout-local" />
  )
})
export const timeoutLocalNarrow = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="timeout-local" />
  )
})
export const timeoutPaired = defineFixture({
  width: 300,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="timeout-paired" />
  )
})
export const timeoutPairedNarrow = defineFixture({
  width: 220,
  render: () => (
    <CombinedSearchHarness initialQuery="cart" initialLatched textOutcome="timeout-paired" />
  )
})
