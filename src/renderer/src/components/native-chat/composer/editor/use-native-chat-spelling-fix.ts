import { useCallback, useState, type KeyboardEvent, type RefObject } from 'react'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store'
import { getIntlLocale } from '@/i18n/i18n'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import type { PromptTextRun } from './native-chat-prompt-document'

type Misspelling = { from: number; to: number; word: string }

export type NativeChatSpellingFix = Misspelling & {
  suggestions: string[]
  active: number
  /** Where the caret was before the first press, for Escape. */
  caret: number
}

const MAX_SUGGESTIONS = 5
const MODIFIER_KEYS = ['Meta', 'Control', 'Alt', 'Shift']

function* misspellings(
  runs: PromptTextRun[],
  isMisspelled: (word: string) => boolean
): Generator<Misspelling> {
  const words = new Intl.Segmenter(getIntlLocale(), { granularity: 'word' })
  for (const run of runs) {
    for (const { segment, index, isWordLike } of words.segment(run.text)) {
      if (isWordLike && isMisspelled(segment)) {
        yield { from: run.from + index, to: run.from + index + segment.length, word: segment }
      }
    }
  }
}

/** The chat.fixSpelling shortcut: select the next misspelled word and offer the spellchecker's suggestions. */
export function useNativeChatSpellingFix(inputRef: RefObject<NativeChatComposerInput | null>): {
  fix: NativeChatSpellingFix | null
  setActive: (index: number) => void
  choose: (suggestion: string | undefined) => void
  close: () => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => boolean
} {
  const [fix, setFix] = useState<NativeChatSpellingFix | null>(null)
  // Stable: the memoized prompt editor takes it as a prop.
  const close = useCallback((): void => setFix(null), [])
  const setActive = (active: number): void => setFix((open) => open && { ...open, active })

  const step = (): void => {
    const input = inputRef.current
    const spelling = window.api?.nativeChat?.spelling
    const enabled = useAppStore.getState().settings?.nativeChatComposerSpellcheck !== false
    if (!input?.textRuns || !spelling || !enabled) {
      return
    }
    const caret = fix ? fix.caret : (input.selectionEnd ?? 0)
    const start = input.selectionStart ?? 0
    // First press takes the word at the caret; each next press the word after the current one.
    let first: Misspelling | undefined
    let next: Misspelling | undefined
    for (const word of misspellings(input.textRuns(), spelling.isMisspelled)) {
      if (!first) {
        first = word
      }
      if (fix ? word.from >= fix.to : word.to >= start) {
        next = word
        break
      }
    }
    const target = next ?? first
    if (!target) {
      setFix(null)
      return
    }
    input.setSelectionRange(target.from, target.to)
    const suggestions = spelling.suggestions(target.word).slice(0, MAX_SUGGESTIONS)
    setFix({ ...target, suggestions, active: 0, caret })
  }

  const choose = (suggestion: string | undefined): void => {
    const input = inputRef.current
    setFix(null)
    // The word may have changed under the menu, as by a click that moved the caret and typed.
    if (
      !fix ||
      !suggestion ||
      !input?.insertText ||
      input.value.slice(fix.from, fix.to) !== fix.word
    ) {
      return
    }
    input.setSelectionRange(fix.from, fix.to)
    input.insertText(suggestion)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (event.nativeEvent.isComposing) {
      return false
    }
    const { keybindings } = useAppStore.getState()
    // Matched here, not in the app key router like chat.find: it acts on the editor's selection
    // and must claim the key before the editor does.
    if (
      keybindingMatchesAction(
        'chat.fixSpelling',
        event.nativeEvent,
        getShortcutPlatform(),
        keybindings
      )
    ) {
      event.preventDefault()
      if (!event.repeat) {
        step()
      }
      return true
    }
    // A modifier pressed on its way to the next chord keeps the menu open.
    if (!fix || MODIFIER_KEYS.includes(event.key)) {
      return false
    }
    const count = fix.suggestions.length
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && count > 0) {
      event.preventDefault()
      setActive((fix.active + (event.key === 'ArrowDown' ? 1 : -1) + count) % count)
      return true
    }
    // Never a send: with no suggestion Enter only closes the menu.
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey) {
      event.preventDefault()
      choose(fix.suggestions[fix.active])
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      inputRef.current?.setSelectionRange(fix.caret, fix.caret)
      close()
      return true
    }
    // Any other key edits as usual; typing replaces the selected word.
    close()
    return false
  }

  return { fix, setActive, choose, close, onKeyDown }
}
