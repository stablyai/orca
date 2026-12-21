// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { DEFAULT_APP_FONT_FAMILY } from '../../../../../../shared/app-lifecycle/appearance/app-font-family'
import { AppFontFamilyControl } from './AppFontFamilyControl'

// The default font is not first, so committing the first option is distinguishable from the fallback.
const SUGGESTIONS = ['Inter', 'Monaco', 'Menlo', DEFAULT_APP_FONT_FAMILY]

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {}
})

afterEach(() => {
  cleanup()
})

// Mirrors the settings store: each update flows back in as the control's value.
function Harness({
  initialValue,
  onUpdate
}: {
  initialValue: string
  onUpdate: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element {
  const [value, setValue] = useState(initialValue)
  return (
    <AppFontFamilyControl
      value={value}
      suggestions={SUGGESTIONS}
      updateSettings={(updates) => {
        onUpdate(updates)
        if (updates.appFontFamily !== undefined) {
          setValue(updates.appFontFamily)
        }
      }}
    />
  )
}

function renderControl(initialValue: string): {
  input: HTMLInputElement
  onUpdate: ReturnType<typeof vi.fn>
} {
  const onUpdate = vi.fn()
  render(<Harness initialValue={initialValue} onUpdate={onUpdate} />)
  return { input: screen.getByRole<HTMLInputElement>('combobox'), onUpdate }
}

function clickClear(): void {
  fireEvent.click(screen.getByRole('button', { name: 'Clear font selection' }))
}

function highlightedOptionName(input: HTMLInputElement): string | null {
  const id = input.getAttribute('aria-activedescendant')
  const option = id ? document.getElementById(id) : null
  return option?.getAttribute('aria-selected') === 'true' ? option.textContent : null
}

function optionNames(): string[] {
  return screen.getAllByRole('option').map((option) => option.textContent ?? '')
}

describe('AppFontFamilyControl', () => {
  it('stays empty after deleting every character so the user can search', () => {
    const { input, onUpdate } = renderControl('Menlo')

    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })

    expect(input.value).toBe('')
    expect(onUpdate).not.toHaveBeenCalled()
    expect(optionNames()).toEqual(SUGGESTIONS)

    fireEvent.change(input, { target: { value: 'mon' } })
    expect(input.value).toBe('mon')
    expect(optionNames()).toEqual(['Monaco'])
    expect(onUpdate).not.toHaveBeenCalled()
  })

  it('clears with a single click on the clear button', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()

    expect(input.value).toBe('')
    expect(onUpdate).not.toHaveBeenCalled()
    expect(optionNames()).toEqual(SUGGESTIONS)

    fireEvent.change(input, { target: { value: 'int' } })
    expect(input.value).toBe('int')
    expect(optionNames()).toEqual(['Inter'])
  })

  it('commits a font picked from the list after clearing', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    fireEvent.change(input, { target: { value: 'int' } })
    fireEvent.click(screen.getByRole('option', { name: 'Inter' }))

    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: 'Inter' })
    expect(input.value).toBe('Inter')
  })

  it('commits a typed font on Enter when no suggestion matches', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    fireEvent.change(input, { target: { value: '  Custom Mono  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: 'Custom Mono' })
    expect(input.value).toBe('Custom Mono')
  })

  it('falls back to the default font when left empty', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    fireEvent.blur(input)

    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: DEFAULT_APP_FONT_FAMILY })
    expect(input.value).toBe(DEFAULT_APP_FONT_FAMILY)
  })

  it('falls back to the default font when Enter confirms a cleared field', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: DEFAULT_APP_FONT_FAMILY })
    expect(input.value).toBe(DEFAULT_APP_FONT_FAMILY)
  })

  it('highlights the first option on the first ArrowDown after clearing', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    expect(highlightedOptionName(input)).toBeNull()

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(highlightedOptionName(input)).toBe('Inter')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: 'Inter' })
    expect(input.value).toBe('Inter')
  })

  it('highlights the first option when ArrowDown reopens a closed menu over a cleared field', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    fireEvent.click(screen.getByRole('button', { name: 'Toggle font suggestions' }))
    expect(screen.queryAllByRole('option')).toEqual([])

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(highlightedOptionName(input)).toBe('Inter')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: 'Inter' })
  })

  it('moves to the second option on a second ArrowDown after clearing', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(highlightedOptionName(input)).toBe('Monaco')

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: 'Monaco' })
    expect(input.value).toBe('Monaco')
  })

  it('reopening a cleared field without an arrow key leaves Enter on the fallback', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    const toggle = screen.getByRole('button', { name: 'Toggle font suggestions' })
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(highlightedOptionName(input)).toBeNull()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: DEFAULT_APP_FONT_FAMILY })
  })

  it('commits the first match on Enter while searching', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    fireEvent.change(input, { target: { value: 'mon' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(onUpdate).toHaveBeenCalledWith({ appFontFamily: 'Monaco' })
    expect(input.value).toBe('Monaco')
  })

  it('shows the default font again without a redundant update when it was already selected', () => {
    const { input, onUpdate } = renderControl(DEFAULT_APP_FONT_FAMILY)

    clickClear()
    expect(input.value).toBe('')
    fireEvent.blur(input)

    expect(onUpdate).not.toHaveBeenCalled()
    expect(input.value).toBe(DEFAULT_APP_FONT_FAMILY)
  })

  it('restores the saved font when Escape cancels a cleared draft', () => {
    const { input, onUpdate } = renderControl('Menlo')

    clickClear()
    fireEvent.keyDown(input, { key: 'Escape' })

    expect(input.value).toBe('Menlo')
    expect(onUpdate).not.toHaveBeenCalled()
  })
})
