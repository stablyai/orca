import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { useAppStore } from '@/store/index'
import { isTextSearchQueryTooLarge as isMarkdownPreviewSearchQueryTooLarge } from '../../../../../../shared/text-search/text-match-ranges'
import {
  createRichMarkdownSearchPlugin,
  liveActiveMatchIndex,
  findRichMarkdownSearchMatches,
  richMarkdownSearchPluginKey
} from './rich-markdown-search'
import { createRichMarkdownSearchMatchesCache } from './rich-markdown-search-matches-cache'
import { useRichMarkdownSearchHighlights } from './useRichMarkdownSearchHighlights'
import { useRichMarkdownSearchShortcuts } from './use-rich-markdown-search-shortcuts'

export function useRichMarkdownSearch({
  editor,
  rootRef,
  scrollContainerRef,
  hostManaged = false
}: {
  editor: Editor | null
  rootRef: RefObject<HTMLDivElement | null>
  scrollContainerRef: RefObject<HTMLDivElement | null>
  /** The host editor carries the search plugin itself and routes Find keys to openSearch/openReplace. */
  hostManaged?: boolean
}) {
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const keybindings = useAppStore((state) => state.keybindings)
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
  const [rawActiveMatchIndex, setRawActiveMatchIndex] = useState(-1)
  const [navigationRequest, setNavigationRequest] = useState({ revision: 0, selectMatch: false })
  const [, setSearchRevision] = useState(0)
  // Debounce full-document match scans to keep typing from freezing large documents.
  const [debouncedQuery, setDebouncedQuery] = useState('')
  // Set when a query edit leaves a stepped match: select the first match once the new query's
  // matches land, so the selection does not stop on the old query's first match on the way.
  const selectFirstMatchOnCommitRef = useRef(false)

  useEffect(() => {
    if (!searchQuery) {
      selectFirstMatchOnCommitRef.current = false
      setDebouncedQuery('')
      return
    }
    const timer = setTimeout(() => {
      setDebouncedQuery(searchQuery)
      // Also covers an edit undone within the debounce, which commits an unchanged query.
      if (selectFirstMatchOnCommitRef.current) {
        selectFirstMatchOnCommitRef.current = false
        setNavigationRequest((request) => ({ revision: request.revision + 1, selectMatch: true }))
      }
    }, 150)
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

  const activeMatchIndex =
    !isSearchOpen || matchCount === 0
      ? -1
      : rawActiveMatchIndex >= 0 && rawActiveMatchIndex < matchCount
        ? rawActiveMatchIndex
        : matchCount > 0
          ? 0
          : -1

  // Hidden replace controls must not bypass the find debounce with a live scan. Keyed on the
  // document, not getLiveMatches, so an edit re-checks which matches are read-only.
  const liveReplaceMatches = useMemo(
    () =>
      // An empty or too-large query finds nothing.
      isReplaceMode && isSearchOpen && searchDocument
        ? findMatches(searchDocument, searchQuery, { matchCase, wholeWord })
        : [],
    [findMatches, isReplaceMode, isSearchOpen, matchCase, searchDocument, searchQuery, wholeWord]
  )
  // A match touching read-only content can't be replaced; the other matches still can.
  const replaceCurrentDisabled = Boolean(
    liveReplaceMatches[liveActiveMatchIndex(activeMatchIndex, liveReplaceMatches.length)]
      ?.touchesReadOnlyAtom
  )
  const replaceAllDisabled =
    liveReplaceMatches.length > 0 && liveReplaceMatches.every((match) => match.touchesReadOnlyAtom)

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
    setRawActiveMatchIndex(-1)
    selectFirstMatchOnCommitRef.current = false
  }, [editor])

  // A new query starts again from its first match, not the old query's position. Leaving a
  // stepped match moves the selection too, once the new query's matches are in.
  const changeSearchQuery = useCallback(
    (query: string) => {
      setSearchQuery(query)
      if (rawActiveMatchIndex > 0) {
        setRawActiveMatchIndex(-1)
        selectFirstMatchOnCommitRef.current = true
      }
    },
    [rawActiveMatchIndex]
  )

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
    const match = liveMatches[liveActiveMatchIndex(activeMatchIndex, liveMatches.length)]
    if (!match || match.touchesReadOnlyAtom) {
      return
    }
    selectFirstMatchOnCommitRef.current = false
    replaceRange(match.from, match.to)
    // Skip matches inside the replacement, including when it still contains the query.
    const replacementEnd = match.from + replaceQuery.length
    const nextIndex = getLiveMatches().findIndex((candidate) => candidate.from >= replacementEnd)
    setRawActiveMatchIndex(Math.max(0, nextIndex))
    setDebouncedQuery(searchQuery)
    setNavigationRequest((request) => ({ revision: request.revision + 1, selectMatch: true }))
  }, [activeMatchIndex, getLiveMatches, replaceQuery, replaceRange, searchQuery])

  const replaceAllMatches = useCallback(() => {
    if (!editor) {
      return
    }
    const editableMatches = getLiveMatches().filter((match) => !match.touchesReadOnlyAtom)
    if (editableMatches.length === 0) {
      return
    }
    selectFirstMatchOnCommitRef.current = false
    const tr = editor.state.tr
    // Replace from the end to preserve remaining offsets and keep all edits in one undo step.
    for (let index = editableMatches.length - 1; index >= 0; index -= 1) {
      const match = editableMatches[index]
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
      const liveMatchCount = getLiveMatches().length
      if (liveMatchCount === 0) {
        return
      }

      selectFirstMatchOnCommitRef.current = false
      setRawActiveMatchIndex((currentIndex) => {
        const baseIndex = currentIndex >= 0 && currentIndex < liveMatchCount ? currentIndex : 0
        return (baseIndex + direction + liveMatchCount) % liveMatchCount
      })
      setDebouncedQuery(searchQuery)
      setNavigationRequest((request) => ({ revision: request.revision + 1, selectMatch: true }))
    },
    [getLiveMatches, searchQuery]
  )

  const handleEditorUpdate = useCallback(() => {
    setSearchRevision((current) => current + 1)
  }, [])

  useEffect(() => {
    if (!editor || hostManaged) {
      return
    }

    const plugin = createRichMarkdownSearchPlugin()
    editor.registerPlugin(plugin)

    return () => {
      editor.unregisterPlugin(richMarkdownSearchPluginKey)
    }
  }, [editor, hostManaged])

  useEffect(() => {
    if (!editor || !isSearchOpen) {
      return
    }

    editor.on('update', handleEditorUpdate)
    return () => {
      editor.off('update', handleEditorUpdate)
    }
  }, [editor, handleEditorUpdate, isSearchOpen])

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

  useRichMarkdownSearchShortcuts({
    enabled: !hostManaged,
    rootRef,
    searchInputRef,
    isSearchOpen,
    keybindings,
    openSearch,
    openReplace,
    closeSearch
  })

  return {
    openSearch,
    openReplace,
    searchState: {
      activeMatchIndex,
      isReplaceMode,
      isSearchOpen,
      matchCase,
      matchCount,
      replaceQuery,
      replaceCurrentDisabled,
      replaceAllDisabled,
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
      setSearchQuery: changeSearchQuery,
      toggleMatchCase,
      toggleReplaceMode,
      toggleWholeWord
    }
  }
}
