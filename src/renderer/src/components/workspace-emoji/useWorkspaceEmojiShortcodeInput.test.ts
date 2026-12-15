// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { expect, it } from 'vitest'
import { useWorkspaceEmojiShortcodeInput } from './useWorkspaceEmojiShortcodeInput'

function renderShortcodeInput(initial: string, maxLength?: number) {
  const input = Object.assign(document.createElement('input'), { value: initial })
  input.setSelectionRange(initial.length, initial.length)
  return renderHook(() => {
    const [value, setValue] = useState(initial)
    const emoji = useWorkspaceEmojiShortcodeInput({
      inputRef: { current: input },
      maxLength,
      onValueChange: setValue,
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

// maxLength stops typing only; a picked emoji and its trailing space could push a name past it.
it('keeps a picked suggestion within maxLength, cutting whole characters only', () => {
  const prefix = `${'a'.repeat(61)} `
  const value = pickFirstSuggestion(renderShortcodeInput(`${prefix}:q`, 64))

  expect(value.length).toBeLessThanOrEqual(64)
  expect(value.startsWith(prefix)).toBe(true)
  expect(value).not.toContain(':q')
  expect(value).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
})

it('leaves a picked suggestion whole when it fits or no limit is set', () => {
  expect(pickFirstSuggestion(renderShortcodeInput('ship :q', 64))).not.toContain(':q')
  const unlimited = pickFirstSuggestion(renderShortcodeInput(`${'a'.repeat(61)} :q`))
  expect(unlimited.length).toBeGreaterThan(64)
})
