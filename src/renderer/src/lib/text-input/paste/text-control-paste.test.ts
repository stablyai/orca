// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pasteTextIntoTextControl } from './text-control-paste'

describe('pasteTextIntoTextControl', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('uses execCommand insertText for direct pastes so native undo/redo history is preserved', async () => {
    const textarea = document.createElement('textarea')
    textarea.value = 'original soul'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.setSelectionRange(0, textarea.value.length)

    const setRangeTextSpy = vi.spyOn(textarea, 'setRangeText')
    const inputListener = vi.fn()
    textarea.addEventListener('input', inputListener)

    const execCommand = vi.fn((commandId: string, _showUI?: boolean, value?: string) => {
      if (commandId !== 'insertText') {
        return false
      }
      const start = textarea.selectionStart ?? 0
      const end = textarea.selectionEnd ?? 0
      textarea.value = `${textarea.value.slice(0, start)}${value ?? ''}${textarea.value.slice(end)}`
      textarea.dispatchEvent(
        new InputEvent('input', { bubbles: true, data: value ?? '', inputType: 'insertText' })
      )
      return true
    })
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true
    })

    const result = await pasteTextIntoTextControl(textarea, 'replacement soul', {
      source: 'app-menu'
    })

    expect(result.status).toBe('pasted')
    if (result.status === 'pasted') {
      expect(result.mode).toBe('direct')
    }
    expect(execCommand).toHaveBeenCalledWith('insertText', false, 'replacement soul')
    expect(setRangeTextSpy).not.toHaveBeenCalled()
    expect(textarea.value).toBe('replacement soul')
    expect(inputListener).toHaveBeenCalledTimes(1)
  })

  it('falls back to setRangeText and input event when execCommand insertText returns false', async () => {
    const textarea = document.createElement('textarea')
    textarea.value = 'hello world'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.setSelectionRange(6, 11)

    const setRangeTextSpy = vi.spyOn(textarea, 'setRangeText')
    const inputListener = vi.fn()
    textarea.addEventListener('input', inputListener)

    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => false),
      configurable: true
    })

    const result = await pasteTextIntoTextControl(textarea, 'orca', {
      source: 'app-menu'
    })

    expect(result.status).toBe('pasted')
    expect(setRangeTextSpy).toHaveBeenCalledWith('orca', 6, 11, 'end')
    expect(textarea.value).toBe('hello orca')
    expect(inputListener).toHaveBeenCalledTimes(1)
  })

  it('does not call execCommand and falls back to setRangeText when target is not activeElement', async () => {
    const textarea = document.createElement('textarea')
    textarea.value = 'hello world'
    const other = document.createElement('input')
    document.body.append(textarea, other)
    textarea.setSelectionRange(6, 11)
    other.focus()
    vi.spyOn(textarea, 'focus').mockImplementation(() => {})

    const setRangeTextSpy = vi.spyOn(textarea, 'setRangeText')
    const execCommand = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true
    })

    const result = await pasteTextIntoTextControl(textarea, 'orca', {
      source: 'programmatic'
    })

    expect(result.status).toBe('pasted')
    expect(execCommand).not.toHaveBeenCalled()
    expect(setRangeTextSpy).toHaveBeenCalledWith('orca', 6, 11, 'end')
    expect(textarea.value).toBe('hello orca')
  })
})
