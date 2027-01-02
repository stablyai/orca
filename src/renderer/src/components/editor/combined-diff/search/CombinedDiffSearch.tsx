import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { editorShortcutMatches } from '../../commands/editor-shortcuts'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import type { CombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { DiffSearchEditors, DiffSearchEditorsContext } from './diff-search-editors'
import {
  findTarget,
  isRevealed,
  matchPosition,
  resolvePosition,
  useDiffHighlights,
  type Target
} from './diff-search-navigation'
import type { SearchPosition, SearchQuery } from './diff-search-types'
import { useDiffSearch } from './use-diff-search'
import { DiffSearchBar } from './DiffSearchBar'
import './diff-search.css'

type Props = {
  children: React.ReactNode
  toolbar: React.ReactNode
  isVisible: boolean
  generation: number
  registry: CombinedDiffSectionLoadRegistry
  sections: DiffSection[]
  sectionIndexByKey: Map<string, number>
  showWhitespace?: boolean
  sideBySide: boolean
  toggleSection: (index: number) => void
  scrollToIndex: (index: number) => void
  markDirectScrollInput: () => void
  viewport: React.RefObject<HTMLDivElement | null>
}

function invalidRegex(query: SearchQuery): boolean {
  if (!query.regex) {
    return false
  }
  try {
    new RegExp(query.text, 'u')
    return false
  } catch {
    return true
  }
}

function findShortcutTarget(event: React.KeyboardEvent<HTMLDivElement>): HTMLElement | undefined {
  const target = event.target
  if (
    !(target instanceof HTMLElement) ||
    !event.currentTarget.contains(target) ||
    target.closest('aside,[role="dialog"],[role="menu"]') ||
    isImeOwnedKeyboardEvent(event)
  ) {
    return
  }
  if (
    !target.closest('[data-combined-diff-search]') &&
    target.closest('input,textarea,select,[contenteditable="true"]') &&
    !target.matches('.monaco-editor .inputarea')
  ) {
    // A note sits inside Monaco's capture listener for single-file Find.
    if (target.closest('.monaco-editor') && editorShortcutMatches('editor.find', event)) {
      event.preventDefault()
      event.stopPropagation()
    }
    return
  }
  return target
}

export function CombinedDiffSearch(props: Props): React.JSX.Element {
  const {
    sections,
    sectionIndexByKey,
    generation,
    registry,
    showWhitespace,
    sideBySide,
    isVisible,
    viewport
  } = props
  const [editors] = useState(() => new DiffSearchEditors())
  const [source, setSource] = useState<{
    target: HTMLElement
    seed: ReturnType<DiffSearchEditors['origin']>
    content?: string
  }>()
  const [query, setQuery] = useState<SearchQuery>({
    text: '',
    matchCase: false,
    wholeWord: false,
    regex: false
  })
  const [position, setPosition] = useState<SearchPosition>()
  const followMatch = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const open = !!source && isVisible
  const selection = source?.seed?.selection
  const section = selection && sections[sectionIndexByKey.get(selection.key) ?? -1]
  const content =
    selection?.side === 'original' ? section?.originalContent : section?.modifiedContent
  const validSelection = selection && section && content === source?.content ? selection : undefined
  const expired = !!query.selection && !validSelection
  const invalid = invalidRegex(query)
  const activeQuery = open && query.text && !invalid && !expired ? query : null
  const { results, clearResults } = useDiffSearch(
    registry,
    editors,
    sections,
    generation,
    activeQuery,
    showWhitespace,
    sideBySide
  )
  const anchor = resolvePosition(position, sectionIndexByKey, sections)
  const current = findTarget(results, anchor, sectionIndexByKey)
  const needsReveal = current && !isRevealed(position, current)
  const { cancel, reveal } = useDiffHighlights(editors, results, current, viewport)

  useLayoutEffect(() => {
    if (source && open) {
      input.current?.focus({ preventScroll: true })
      input.current?.select()
    }
  }, [source, open])
  useLayoutEffect(() => {
    cancel()
  }, [cancel, activeQuery, generation, sideBySide, showWhitespace])

  function stopNavigation(): void {
    followMatch.current = false
    cancel()
  }
  function change(next: SearchQuery, start: SearchPosition | undefined): void {
    clearResults()
    setQuery(next)
    setPosition(start)
    followMatch.current = !!next.text
  }
  function close(): void {
    clearResults()
    setSource(undefined)
    stopNavigation()
    setPosition(undefined)
    if (current) {
      if (!editors.focusMatch(current.key, current.match)) {
        root.current?.focus({ preventScroll: true })
      }
      return
    }
    const target = source?.target
    const restore = target?.isConnected && target.getClientRects().length ? target : root.current
    restore?.focus({ preventScroll: true })
  }
  function handleKey(event: React.KeyboardEvent<HTMLDivElement>): void {
    const target = isVisible && findShortcutTarget(event)
    if (!target) {
      return
    }
    if (open && event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (!editorShortcutMatches('editor.find', event)) {
      // A rebound Find must not fall through to Monaco's default single-pane shortcut.
      if (
        target.matches('.monaco-editor .inputarea') &&
        keybindingMatchesAction('editor.find', event, getShortcutPlatform())
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) {
      return
    }
    const seed = editors.origin(target)
    if (target.closest('[data-combined-diff-search]') || (open && !seed?.selection)) {
      input.current?.focus()
      input.current?.select()
      return
    }
    const start = seed?.selection && sections[sectionIndexByKey.get(seed.selection.key) ?? -1]
    setSource({
      target,
      seed,
      content:
        seed?.selection?.side === 'original' ? start?.originalContent : start?.modifiedContent
    })
    change({ ...query, text: seed?.text ?? query.text, selection: undefined }, seed?.position)
  }

  function navigate(key: string, target?: Target): void {
    const index = sectionIndexByKey.get(key)
    if (index === undefined) {
      return
    }
    stopNavigation()
    props.markDirectScrollInput()
    if (sections[index].collapsed) {
      props.toggleSection(index)
    }
    if (!target || !editors.mounted.has(key)) {
      props.scrollToIndex(index)
    }
    if (target) {
      followMatch.current = true
      setPosition(matchPosition(target, sections[index]))
      reveal(target)
    }
    input.current?.focus({ preventScroll: true })
  }

  // Settle the new target before advancing, without pulling a reader back after manual scrolling.
  const revealCurrent = useEffectEvent(() => {
    if (followMatch.current && needsReveal && current && document.activeElement === input.current) {
      navigate(current.key, current)
    }
  })
  useLayoutEffect(() => {
    if (results?.pending === 0) {
      revealCurrent()
    }
  }, [results])

  return (
    <DiffSearchEditorsContext.Provider value={editors}>
      <div
        className="flex min-h-0 flex-1 flex-col outline-none"
        tabIndex={-1}
        ref={root}
        onKeyDownCapture={handleKey}
        onWheelCapture={stopNavigation}
        onTouchMoveCapture={stopNavigation}
        onPointerDownCapture={stopNavigation}
      >
        {props.toolbar}
        {open && (
          <DiffSearchBar
            input={input}
            query={query}
            selection={validSelection}
            results={results}
            current={current?.index}
            invalid={invalid}
            expired={expired}
            change={(next) => change(next, source?.seed?.position)}
            close={close}
            visit={(key) => navigate(key)}
            move={(offset) => {
              const target =
                needsReveal && offset > 0
                  ? current
                  : findTarget(results, anchor, sectionIndexByKey, offset)
              if (target) {
                navigate(target.key, target)
              }
            }}
          />
        )}
        {props.children}
      </div>
    </DiffSearchEditorsContext.Provider>
  )
}
