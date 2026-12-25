// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { expect, it } from 'vitest'
import '@/lib/workspace/display/workspace-emoji-shortcode-dataset-eager'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import { useWorkspaceEmojiShortcodeInput } from './useWorkspaceEmojiShortcodeInput'

function renderShortcodeInput(initial: string, maxLength?: number) {
  const input = Object.assign(document.createElement('input'), { value: initial })
  input.setSelectionRange(initial.length, initial.length)
  const pendingShortcodes = new PendingWorkspaceEmojiShortcodes()
  return renderHook(() => {
    const [value, setValue] = useState(initial)
    const emoji = useWorkspaceEmojiShortcodeInput({
      inputRef: { current: input },
      maxLength,
      onValueChange: setValue,
      pendingShortcodes,
      value
    })
    return { value, emoji }
  })
}

function pickFirstSuggestion(hook: ReturnType<typeof renderShortcodeInput>): string {
  act(() => hook.result.current.emoji.syncCursor())
  const [first] = hook.result.current.emoji.suggestions
  expect(first).toBeDefined()
  act(() => hook.result.current.emoji.selectSuggestion(first!))
  return hook.result.current.value
}

function pickFirstSuggestionAt(initial: string, cursor: number, maxLength: number): string {
  const hook = renderShortcodeInput(initial, maxLength)
  const input = Object.assign(document.createElement('input'), { value: initial })
  input.setSelectionRange(cursor, cursor)
  act(() => hook.result.current.emoji.syncCursor(input))
  const [first] = hook.result.current.emoji.suggestions
  expect(first).toBeDefined()
  act(() => hook.result.current.emoji.selectSuggestion(first!))
  return hook.result.current.value
}

// maxLength stops typing only; a picked emoji and its trailing space could push a name past it.
it('leaves the name as typed when a picked suggestion would not fit', () => {
  const typed = `${'a'.repeat(61)} :q`
  expect(pickFirstSuggestion(renderShortcodeInput(typed, 64))).toBe(typed)
})

it('keeps text after the shortcode instead of cutting it to fit', () => {
  const typed = `:q${'x'.repeat(62)}`
  expect(pickFirstSuggestionAt(typed, 2, 64)).toBe(typed)
})

it('leaves a picked suggestion whole when it fits or no limit is set', () => {
  expect(pickFirstSuggestion(renderShortcodeInput('ship :q', 64))).not.toContain(':q')
  const unlimited = pickFirstSuggestion(renderShortcodeInput(`${'a'.repeat(61)} :q`))
  expect(unlimited.length).toBeGreaterThan(64)
})
