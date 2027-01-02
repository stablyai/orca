'use client'

import { GitBranch, Hash, MessageCircle, Search, X } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { loadSearchIndex } from '@/lib/search/load-search-index'
import {
  normalizeTerm,
  searchDocs,
  WORD_PATTERN,
  type SearchIndex,
  type SearchResults
} from '@/lib/search/search-docs'

const NO_RESULTS: SearchResults = { hits: [], matchedWords: new Set() }

function Highlighted({ text, words }: { text: string; words: ReadonlySet<string> }) {
  const nodes: React.ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(WORD_PATTERN)) {
    if (words.has(normalizeTerm(match[0]))) {
      nodes.push(
        text.slice(last, match.index),
        <mark key={match.index} className="bg-transparent font-semibold text-foreground">
          {match[0]}
        </mark>
      )
      last = match.index + match[0].length
    }
  }
  return [...nodes, text.slice(last)]
}

type Props = {
  dialogId?: string
  onClose: () => void
}

const DIALOG_FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'

const POPULAR_SEARCHES: {
  breadcrumb: string[]
  title: string
  description: string
  url: string
}[] = [
  {
    breadcrumb: ['Documentation', 'The Orca Model', 'Worktrees'],
    title: 'Worktrees',
    description:
      "Every feature or bug gets its own on-disk copy of the repo via git worktree — parallel agents never step on each other's files.",
    url: '/docs/model/worktrees'
  },
  {
    breadcrumb: ['Working with Agents', 'Hot-swap Codex accounts'],
    title: 'Hot-swap Codex accounts',
    description:
      'Switch between multiple Codex or Claude accounts in one click to maximize tokens — no re-login, no config editing.',
    url: '/docs/agents/codex-hot-swap'
  },
  {
    breadcrumb: ['Browser & Design Mode', 'Design Mode'],
    title: 'Design Mode',
    description:
      'Click any UI element in the Orca browser — its HTML, computed styles, and screenshot drop straight into the agent chat.',
    url: '/docs/browser/design-mode'
  },
  {
    breadcrumb: ['Reviewing & Shipping Code', 'Annotate AI Diff'],
    title: 'Annotate AI Diff',
    description:
      'Leave inline comments on any line of an agent-generated hunk, then batch them back to the agent for revision.',
    url: '/docs/review/annotate-ai-diff'
  },
  {
    breadcrumb: ['Recipes', 'Race three agents on the same task'],
    title: 'Race three agents on the same task',
    description:
      'Same prompt, three worktrees, three different agents — pick the winning diff and throw the rest away.',
    url: '/docs/recipes/parallel-agents'
  },
  {
    breadcrumb: ['Working with Agents', 'Agent hooks & memory'],
    title: 'Agent hooks & memory',
    description:
      "Orca reads each repo's .claude/ and .codex/ config, runs your hooks on worktree create, and surfaces CLAUDE.md / AGENTS.md inline.",
    url: '/docs/agents/hooks-memory'
  },
  {
    breadcrumb: ['Recipes', 'Work on a remote machine over SSH'],
    title: 'Work on a remote machine over SSH',
    description:
      'Point Orca at any SSH target — a dev box, a GPU host, a cloud sandbox — and open remote repos or just folders. Same editor, same diff view, different compute.',
    url: '/docs/recipes/remote-worktrees'
  }
]

export default function SearchDialog({ dialogId = 'docs-search-dialog', onClose }: Props) {
  const [search, setSearch] = useState('')
  const [index, setIndex] = useState<SearchIndex | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const router = useRouter()

  const hasQuery = search.trim().length > 0
  const { hits, matchedWords } = useMemo(
    () => (index ? searchDocs(index, search) : NO_RESULTS),
    [index, search]
  )
  const results = useMemo(() => hits.flatMap((hit) => [hit, ...hit.sections]), [hits])

  const selectedIndex = Math.min(activeIndex, Math.max(results.length - 1, 0))

  useEffect(() => {
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => window.clearTimeout(focusTimer)
  }, [])

  useEffect(() => {
    let active = true
    loadSearchIndex().then(
      (loaded) => active && setIndex(loaded),
      () => active && setLoadFailed(true)
    )
    return () => {
      active = false
    }
  }, [])

  function handleSearchChange(value: string) {
    setSearch(value)
    setActiveIndex(0)
    listRef.current?.scrollTo({ top: 0 })
    if (loadFailed) {
      setLoadFailed(false)
      loadSearchIndex().then(setIndex, () => setLoadFailed(true))
    }
  }

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = prev
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        const controls = dialogRef.current?.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE_SELECTOR)
        if (!controls?.length) {
          return
        }
        const first = controls[0]
        const last = controls.item(controls.length - 1)
        if (!first || !last) {
          return
        }
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowDown' && document.activeElement === inputRef.current) {
        e.preventDefault()
        setActiveIndex(Math.min(selectedIndex + 1, Math.max(results.length - 1, 0)))
      } else if (e.key === 'ArrowUp' && document.activeElement === inputRef.current) {
        e.preventDefault()
        setActiveIndex(Math.max(selectedIndex - 1, 0))
      } else if (e.key === 'Enter' && document.activeElement === inputRef.current) {
        const r = results[selectedIndex]
        if (r) {
          e.preventDefault()
          router.push(r.url)
          onClose()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [results, selectedIndex, router, onClose])

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${selectedIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  return (
    <div className="fixed inset-0 z-[100] flex items-start justify-center px-4 pt-[12vh]">
      <button
        type="button"
        aria-label="Close search"
        tabIndex={-1}
        onClick={onClose}
        className="absolute inset-0 bg-background/80 backdrop-blur-sm"
      />
      <div
        id={dialogId}
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Search documentation"
        className="relative w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-floating"
      >
        <div className="flex items-center gap-3 border-b border-border px-4">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search docs…"
            aria-label="Search documentation"
            className="flex-1 bg-transparent py-3.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div ref={listRef} className="scrollbar-sleek max-h-[60vh] overflow-y-auto">
          {hasQuery && !index && (
            <div className="px-4 py-6 text-sm text-muted-foreground">
              {loadFailed ? 'Search couldn’t load. Keep typing to try again.' : 'Searching…'}
            </div>
          )}
          {hasQuery && index && results.length === 0 && (
            <div className="px-4 py-6">
              <div className="text-sm text-muted-foreground">
                No results for &ldquo;{search}&rdquo;.
              </div>
              <div className="mb-4 mt-5 text-sm text-muted-foreground">
                Can&rsquo;t find what you need? Check the source or ask us directly:
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <a
                  href="https://github.com/stablyai/orca"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={onClose}
                  className="flex-1 rounded-md border border-border bg-card px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <div className="flex items-center gap-2.5 text-left">
                    <GitBranch className="size-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="font-medium">View on GitHub</div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        Browse the source code
                      </div>
                    </div>
                  </div>
                </a>
                <a
                  href="https://discord.gg/fzjDKHxv8Q"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={onClose}
                  className="flex-1 rounded-md border border-border bg-card px-3 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                >
                  <div className="flex items-center gap-2.5 text-left">
                    <MessageCircle className="size-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <div className="font-medium">Join Discord</div>
                      <div className="truncate text-[11px] text-muted-foreground">
                        Ask the community
                      </div>
                    </div>
                  </div>
                </a>
              </div>
            </div>
          )}
          {!hasQuery && (
            <div className="px-3 py-3">
              <div className="px-2 pb-2 text-xs text-muted-foreground">Popular searches</div>
              <ul className="space-y-0.5">
                {POPULAR_SEARCHES.map((item) => (
                  <li key={item.url}>
                    <Link
                      href={item.url}
                      onClick={onClose}
                      className="group block rounded-md px-3 py-2.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <div className="mb-1 truncate text-[11px] text-muted-foreground">
                        {item.breadcrumb.map((crumb, i) => (
                          <Fragment key={i}>
                            {i > 0 && <span className="mx-1.5 text-muted-foreground">›</span>}
                            {crumb}
                          </Fragment>
                        ))}
                      </div>
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-[13px] text-muted-foreground">#</span>
                        <span className="truncate text-sm font-semibold text-foreground">
                          {item.title}
                        </span>
                      </div>
                      <div className="mt-0.5 line-clamp-2 text-xs leading-snug text-muted-foreground">
                        {item.description}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {hits.length > 0 && (
            <ul className="space-y-1 p-2">
              {hits.map((hit) => (
                <li key={hit.url}>
                  {[hit, ...hit.sections].map((result) => {
                    const i = results.indexOf(result)
                    const isPage = 'title' in result
                    return (
                      <Link
                        key={result.url}
                        href={result.url}
                        onClick={onClose}
                        onMouseMove={() => setActiveIndex(i)}
                        data-idx={i}
                        data-selected={i === selectedIndex}
                        className={cn(
                          'block rounded-md px-3 py-2 text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                          !isPage && 'ms-3 rounded-s-none border-s border-border py-1.5',
                          i === selectedIndex && 'bg-accent'
                        )}
                      >
                        {isPage ? (
                          <div className="flex items-baseline justify-between gap-3">
                            <span className="truncate text-sm font-semibold text-foreground">
                              {result.title}
                            </span>
                            <span className="max-w-[45%] shrink-0 truncate text-[11px]">
                              {result.breadcrumbs.join(' › ')}
                            </span>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 text-[13px] text-foreground">
                            <Hash
                              className="size-3 shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                            <span className="truncate">{result.heading}</span>
                          </div>
                        )}
                        {result.snippet && (
                          <div className="mt-0.5 truncate text-xs leading-snug">
                            <Highlighted text={result.snippet} words={matchedWords} />
                          </div>
                        )}
                      </Link>
                    )
                  })}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
