import { useLayoutEffect, useRef, useState } from 'react'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { editorShortcutMatches } from '../../commands/editor-shortcuts'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import type { CombinedDiffSectionLoadRegistry } from '../load-sections/combined-diff-section-load-registry'
import { DiffSearchEditors, DiffSearchEditorsContext } from './diff-search-editors'
import { findTarget, useDiffHighlights, type Target } from './diff-search-navigation'
import type { SearchQuery } from './diff-search-types'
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
    generation: number
    seed: ReturnType<DiffSearchEditors['selection']>
    content?: string
  }>()
  const [query, setQuery] = useState<SearchQuery>({
    text: '',
    matchCase: false,
    wholeWord: false,
    regex: false
  })
  const [selected, setSelected] = useState<Target>()
  const root = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const open = !!source && source.generation === generation && isVisible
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
  const current = findTarget(results, selected)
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

  function change(next: SearchQuery): void {
    clearResults()
    setQuery(next)
    setSelected(undefined)
  }
  function close(): void {
    clearResults()
    setSource(undefined)
    setSelected(undefined)
    const target = source?.target
    const restore = target?.isConnected && target.getClientRects().length ? target : root.current
    restore?.focus({ preventScroll: true })
  }
  function handleKey(event: React.KeyboardEvent<HTMLDivElement>): void {
    const target = event.target
    if (
      !isVisible ||
      !(target instanceof HTMLElement) ||
      !event.currentTarget.contains(target) ||
      target.closest('aside,[role="dialog"],[role="menu"]') ||
      isImeOwnedKeyboardEvent(event)
    ) {
      return
    }
    const inBar = target.closest('[data-combined-diff-search]')
    if (
      !inBar &&
      target.closest('input,textarea,select,[contenteditable="true"]') &&
      !target.matches('.monaco-editor .inputarea')
    ) {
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
    if (inBar) {
      input.current?.focus()
      input.current?.select()
      return
    }
    const seed = editors.selection(target)
    const start = seed && sections[sectionIndexByKey.get(seed.selection.key) ?? -1]
    setSource({
      target,
      generation,
      seed,
      content: seed?.selection.side === 'original' ? start?.originalContent : start?.modifiedContent
    })
    change({ ...query, text: seed?.text ?? query.text, selection: undefined })
  }

  function navigate(key: string, target?: Target): void {
    const index = sectionIndexByKey.get(key)
    if (index === undefined) {
      return
    }
    cancel()
    props.markDirectScrollInput()
    if (sections[index].collapsed) {
      props.toggleSection(index)
    }
    if (!target || !editors.mounted.has(key)) {
      props.scrollToIndex(index)
    }
    if (target) {
      setSelected(target)
      reveal(target)
    }
    input.current?.focus({ preventScroll: true })
  }

  return (
    <DiffSearchEditorsContext.Provider value={editors}>
      <div
        className="flex min-h-0 flex-1 flex-col outline-none"
        tabIndex={-1}
        ref={root}
        onKeyDownCapture={handleKey}
        onWheelCapture={cancel}
        onTouchMoveCapture={cancel}
        onPointerDownCapture={cancel}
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
            change={change}
            close={close}
            visit={(key) => navigate(key)}
            move={(offset) => {
              const target = findTarget(results, selected, offset)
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
