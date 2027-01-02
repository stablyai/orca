import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import type { EditorEvents } from '@tiptap/core'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isMarkdownPreviewFindShortcut,
  isMarkdownPreviewReplaceShortcut
} from '../../markdown-preview/search/markdown-preview-search'
import { isTextSearchQueryTooLarge as isMarkdownPreviewSearchQueryTooLarge } from '#shared/text-search/text-match-ranges'
import {
  createRichMarkdownSearchPlugin,
  findRichMarkdownSearchMatches,
  richMarkdownSearchPluginKey,
  type RichMarkdownSearchMatch
} from './rich-markdown-search'
import { createRichMarkdownSearchMatchesCache } from './rich-markdown-search-matches-cache'
import { useRichMarkdownSearchHighlights } from './useRichMarkdownSearchHighlights'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

// One past the match's start, so text inserted right before the match moves it too.
// Matches inside one read-only atom share their range; `ordinal` tells them apart.
type ActiveMatch = { position: number; ordinal: number }

const FIRST_MATCH: ActiveMatch = { position: 0, ordinal: 0 }

function matchIndexAt(
  matches: RichMarkdownSearchMatch[],
  { position, ordinal }: ActiveMatch
): number {
  const first = Math.max(
    0,
    matches.findIndex((match) => match.to > position || match.from + 1 === position)
  )
  return matches[first + ordinal]?.from === matches[first]?.from ? first + ordinal : first
}

export function useRichMarkdownSearch({
  editor,
  rootRef,
  scrollContainerRef
}: {
  editor: Editor | null
  rootRef: RefObject<HTMLDivElement | null>
  scrollContainerRef: RefObject<HTMLDivElement | null>
}) {
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const keybindings = useAppStoreKey('keybindings')
  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const findMatches = useMemo(
    () =>
      editor && isSearchOpen
        ? createRichMarkdownSearchMatchesCache()
        : findRichMarkdownSearchMatches,
    [editor, isSearchOpen]
  )
  const [isReplaceMode, setIsReplaceMode] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [replaceQuery, setReplaceQuery] = useState('')
  // Persist match options across find sessions, matching the source editor.
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [active, setActive] = useState(FIRST_MATCH)
  const [navigationRequest, setNavigationRequest] = useState({ revision: 0, selectMatch: false })
  const [, setSearchRevision] = useState(0)
  // Debounce full-document match scans to keep typing from freezing large documents.
  const [debouncedQuery, setDebouncedQuery] = useState('')

  useEffect(() => {
    if (!searchQuery) {
      setDebouncedQuery('')
      return
    }
    const timer = setTimeout(() => setDebouncedQuery(searchQuery), 150)
    return () => clearTimeout(timer)
  }, [searchQuery])
  const searchRequestQuery = isMarkdownPreviewSearchQueryTooLarge(debouncedQuery)
    ? ''
    : debouncedQuery
  const searchDocument = editor && !editor.isDestroyed ? editor.state.doc : null

  const matches = useMemo(() => {
    if (!searchDocument || !isSearchOpen || !searchRequestQuery) {
      return []
    }
    return findMatches(searchDocument, searchRequestQuery, {
      matchCase,
      wholeWord
    })
  }, [findMatches, isSearchOpen, searchRequestQuery, searchDocument, matchCase, wholeWord])

  const matchCount = matches.length

  const getLiveMatches = useCallback(() => {
    if (
      !editor ||
      editor.isDestroyed ||
      !isSearchOpen ||
      !searchQuery ||
      isMarkdownPreviewSearchQueryTooLarge(searchQuery)
    ) {
      return []
    }
    // Replacement mutates ranges immediately, so use the live query rather than stale debounced highlights.
    return findMatches(editor.state.doc, searchQuery, {
      matchCase,
      wholeWord
    })
  }, [editor, findMatches, isSearchOpen, matchCase, searchQuery, wholeWord])

  // Hidden replace controls must not bypass the find debounce with a live scan.
  const replaceDisabled =
    isReplaceMode && getLiveMatches().some((match) => match.touchesReadOnlyAtom)

  const activeMatchIndex = !isSearchOpen || matchCount === 0 ? -1 : matchIndexAt(matches, active)
  const activeMatch = matches[activeMatchIndex]

  const openSearch = useCallback(() => {
    if (isSearchOpen) {
      // Why: same-value setState is a no-op so the focus effect won't re-fire.
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    } else {
      setIsSearchOpen(true)
    }
  }, [isSearchOpen])

  const openReplace = useCallback(() => {
    setIsReplaceMode(true)
    if (isSearchOpen) {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    } else {
      setIsSearchOpen(true)
    }
  }, [isSearchOpen])

  const closeSearch = useCallback(() => {
    // Focus the editor before Find unmounts its input; a deferred focus leaves Mod+F landing outside the editor.
    if (editor && !editor.isDestroyed) {
      editor.view.focus()
    }
    setIsSearchOpen(false)
    setIsReplaceMode(false)
    setSearchQuery('')
    setReplaceQuery('')
    setDebouncedQuery('')
    setActive(FIRST_MATCH)
  }, [editor])

  const toggleMatchCase = useCallback(() => setMatchCase((value) => !value), [])
  const toggleWholeWord = useCallback(() => setWholeWord((value) => !value), [])
  const toggleReplaceMode = useCallback(() => setIsReplaceMode((value) => !value), [])

  const replaceRange = useCallback(
    (from: number, to: number) => {
      if (!editor) {
        return
      }
      const tr = editor.state.tr
      // Empty replacements must delete explicitly because ProseMirror text nodes cannot hold an empty string.
      if (replaceQuery) {
        tr.insertText(replaceQuery, from, to)
      } else {
        tr.delete(from, to)
      }
      editor.view.dispatch(tr)
    },
    [editor, replaceQuery]
  )

  const replaceCurrentMatch = useCallback(() => {
    const liveMatches = getLiveMatches()
    if (liveMatches.length === 0) {
      return
    }
    const match = liveMatches[matchIndexAt(liveMatches, active)]
    if (!match || liveMatches.some((candidate) => candidate.touchesReadOnlyAtom)) {
      return
    }
    replaceRange(match.from, match.to)
    // Skip matches inside the replacement, including when it still contains the query.
    const replacementEnd = match.from + replaceQuery.length
    const next = getLiveMatches().find((candidate) => candidate.from >= replacementEnd)
    setActive(next ? { position: next.from + 1, ordinal: 0 } : FIRST_MATCH)
    setDebouncedQuery(searchQuery)
    setNavigationRequest((request) => ({ revision: request.revision + 1, selectMatch: true }))
  }, [active, getLiveMatches, replaceQuery, replaceRange, searchQuery])

  const replaceAllMatches = useCallback(() => {
    if (!editor) {
      return
    }
    const liveMatches = getLiveMatches()
    if (
      liveMatches.length === 0 ||
      liveMatches.some((candidate) => candidate.touchesReadOnlyAtom)
    ) {
      return
    }
    const tr = editor.state.tr
    // Replace from the end to preserve remaining offsets and keep all edits in one undo step.
    for (let index = liveMatches.length - 1; index >= 0; index -= 1) {
      const match = liveMatches[index]
      if (replaceQuery) {
        tr.insertText(replaceQuery, match.from, match.to)
      } else {
        tr.delete(match.from, match.to)
      }
    }
    editor.view.dispatch(tr)
    setDebouncedQuery(searchQuery)
    setNavigationRequest((request) => ({ revision: request.revision + 1, selectMatch: false }))
  }, [editor, getLiveMatches, replaceQuery, searchQuery])

  const moveToMatch = useCallback(
    (direction: 1 | -1) => {
      const liveMatches = getLiveMatches()
      if (liveMatches.length === 0) {
        return
      }

      setActive((current) => {
        const index =
          (matchIndexAt(liveMatches, current) + direction + liveMatches.length) % liveMatches.length
        const { from } = liveMatches[index]
        const ordinal = index - liveMatches.findIndex((match) => match.from === from)
        return { position: from + 1, ordinal }
      })
      setDebouncedQuery(searchQuery)
      setNavigationRequest((request) => ({ revision: request.revision + 1, selectMatch: true }))
    },
    [getLiveMatches, searchQuery]
  )

  const handleEditorTransaction = useCallback(
    ({ editor: changed, transaction, appendedTransactions }: EditorEvents['transaction']) => {
      if (changed.state.doc === transaction.before) {
        return
      }
      const followReload: ((position: number) => number) | undefined =
        transaction.getMeta('followPosition')
      setActive((current) => {
        // Keep a position whose match is broken for now; retyping or undo brings it back.
        const start =
          current.position ||
          (activeMatch && searchDocument === transaction.before ? activeMatch.from + 1 : 0)
        const position = appendedTransactions.reduce(
          (moved, appended) => appended.mapping.map(moved, -1),
          followReload?.(start) ?? transaction.mapping.map(start, -1)
        )
        return { ...current, position }
      })
      setSearchRevision((current) => current + 1)
    },
    [activeMatch, searchDocument]
  )

  useEffect(() => {
    if (!editor) {
      return
    }

    const plugin = createRichMarkdownSearchPlugin()
    editor.registerPlugin(plugin)

    return () => {
      editor.unregisterPlugin(richMarkdownSearchPluginKey)
    }
  }, [editor])

  useEffect(() => {
    if (!editor || !isSearchOpen) {
      return
    }

    // A reload from disk or another view emits no 'update'.
    editor.on('transaction', handleEditorTransaction)
    return () => {
      editor.off('transaction', handleEditorTransaction)
    }
  }, [editor, handleEditorTransaction, isSearchOpen])

  useEffect(() => {
    if (!isSearchOpen) {
      return
    }
    searchInputRef.current?.focus()
    searchInputRef.current?.select()
  }, [isSearchOpen])

  useRichMarkdownSearchHighlights({
    activeMatchIndex,
    editor,
    matchCase,
    matches,
    navigationRequest,
    query: isSearchOpen ? searchRequestQuery : '',
    scrollContainerRef,
    wholeWord,
    rootRef,
    searchDocument
  })

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const root = rootRef.current
      if (!root || isImeOwnedKeyboardEvent(event)) {
        return
      }

      const target = event.target
      const targetInsideEditor = target instanceof Node && root.contains(target)
      const platform = getShortcutPlatform()
      const openFromShortcut = !targetInsideEditor
        ? null
        : isMarkdownPreviewFindShortcut(event, platform, keybindings)
          ? openSearch
          : isMarkdownPreviewReplaceShortcut(event, platform, keybindings)
            ? openReplace
            : null
      if (openFromShortcut) {
        event.preventDefault()
        event.stopPropagation()
        openFromShortcut()
        return
      }

      // Review note editors own Escape to cancel; a held Escape closing a note, bubble, or menu must not also close Find.
      if (
        event.key === 'Escape' &&
        !event.repeat &&
        isSearchOpen &&
        !(target instanceof HTMLTextAreaElement) &&
        (targetInsideEditor || target === searchInputRef.current)
      ) {
        event.preventDefault()
        event.stopPropagation()
        closeSearch()
      }
    }

    addAppKeyListener('keydown', handleKeyDown)
    return () => removeAppKeyListener('keydown', handleKeyDown)
  }, [closeSearch, isSearchOpen, keybindings, openReplace, openSearch, rootRef])

  return {
    openSearch,
    searchState: {
      activeMatchIndex,
      isReplaceMode,
      isSearchOpen,
      matchCase,
      matchCount,
      replaceQuery,
      replaceDisabled,
      searchQuery,
      searchInputRef,
      wholeWord
    },
    searchActions: {
      closeSearch,
      moveToMatch,
      replaceAllMatches,
      replaceCurrentMatch,
      setReplaceQuery,
      setSearchQuery,
      toggleMatchCase,
      toggleReplaceMode,
      toggleWholeWord
    }
  }
}
