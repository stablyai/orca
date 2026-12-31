import { useEffect } from 'react'
import { useMarkdownCodeHighlightMode } from '@/lib/markdown/use-markdown-code-highlight-mode'
import { revealMarkdownNavigationDetails } from '../../markdown/navigation/markdown-navigation-details'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import {
  applyMarkdownPreviewSearchHighlights,
  clearMarkdownPreviewSearchHighlights,
  setActiveMarkdownPreviewSearchMatch
} from './markdown-preview-search'
import { getMarkdownPreviewAnchorScrollTop } from '../viewport/markdown-preview-anchor-navigation'

export function revealMarkdownPreviewMatchContainer(match: Range): HTMLElement | null {
  const parent = match.startContainer.parentElement
  if (parent?.closest('details:not([open])')) {
    // Direct body text has no wrapper, and navigation starts at the target's parent.
    if (parent instanceof HTMLDetailsElement) {
      parent.open = true
    }
    revealMarkdownNavigationDetails(parent)
  }
  return parent
}

function revealMatch(match: Range): void {
  const parent = revealMarkdownPreviewMatchContainer(match)
  parent?.scrollIntoView({ block: 'center', inline: 'nearest' })
  const preview = parent?.closest<HTMLElement>('.markdown-preview')
  // Text in closed details can have bounds, and other unrendered text has no height.
  if (!preview || !parent?.checkVisibility() || match.getBoundingClientRect().height === 0) {
    return
  }
  // Front matter scrolls inside its own box.
  const box = parent.closest('pre')
  if (box && box.scrollHeight > box.clientHeight) {
    box.scrollTo({ top: getMarkdownPreviewAnchorScrollTop(box, match, 'center') })
  }
  // Centering a tall code block can leave the match off screen.
  const bounds = match.getBoundingClientRect()
  const viewport = preview.getBoundingClientRect()
  if (bounds.top < viewport.top || bounds.bottom > viewport.bottom) {
    preview.scrollTo({ top: getMarkdownPreviewAnchorScrollTop(preview, match, 'center') })
  }
}

export function useMarkdownPreviewDomSearch(
  foundation: MarkdownPreviewFoundation,
  disabled: boolean
): void {
  const {
    bodyRef,
    searchInstanceRef,
    isSearchOpen,
    matchesRef,
    query,
    renderedContent,
    setActiveMatchIndex,
    setMatchCount,
    setSearchRevision,
    activeMatchIndex,
    matchCount,
    searchRevision
  } = foundation
  // A mode change replaces the code text nodes the matches point into.
  const codeHighlightMode = useMarkdownCodeHighlightMode(disabled ? '' : renderedContent)
  useEffect(() => {
    const body = bodyRef.current
    if (disabled || !body) {
      return
    }

    const instanceId = searchInstanceRef.current

    if (!isSearchOpen) {
      matchesRef.current = []
      setMatchCount(0)
      clearMarkdownPreviewSearchHighlights(instanceId)
      return
    }

    const matches = applyMarkdownPreviewSearchHighlights(instanceId, body, query)
    matchesRef.current = matches
    setMatchCount(matches.length)
    setSearchRevision((value) => value + 1)
    setActiveMatchIndex((cur) =>
      matches.length === 0 ? -1 : cur >= 0 && cur < matches.length ? cur : 0
    )

    return () => clearMarkdownPreviewSearchHighlights(instanceId)
  }, [
    bodyRef,
    codeHighlightMode,
    disabled,
    isSearchOpen,
    matchesRef,
    query,
    renderedContent,
    searchInstanceRef,
    setActiveMatchIndex,
    setMatchCount,
    setSearchRevision
  ])

  useEffect(() => {
    if (disabled) {
      return
    }
    setActiveMarkdownPreviewSearchMatch(
      searchInstanceRef.current,
      matchesRef.current,
      activeMatchIndex
    )
    const active = matchesRef.current[activeMatchIndex]
    if (active) {
      revealMatch(active)
    }
  }, [activeMatchIndex, disabled, matchCount, matchesRef, searchInstanceRef, searchRevision])
}
