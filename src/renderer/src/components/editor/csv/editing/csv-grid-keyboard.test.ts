import type { KeyboardEvent } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { csvGridKeyDown } from './csv-grid-keyboard'

function makeGridKeyEvent(init: {
  key: string
  code: string
  ctrlKey?: boolean
  metaKey?: boolean
}): { event: KeyboardEvent<HTMLDivElement>; preventDefault: ReturnType<typeof vi.fn> } {
  const target = {}
  const preventDefault = vi.fn()
  const base = {
    key: init.key,
    code: init.code,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    defaultPrevented: false,
    target,
    currentTarget: target,
    nativeEvent: { isComposing: false },
    preventDefault
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every KeyboardEvent field read by csvGridKeyDown
  const event = base as unknown as KeyboardEvent<HTMLDivElement>
  return { event, preventDefault }
}

describe('csvGridKeyDown', () => {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')

  afterEach(() => {
    Reflect.deleteProperty(globalThis, '__ORCA_WEB_CLIENT__')
    if (originalNavigator) {
      Object.defineProperty(globalThis, 'navigator', originalNavigator)
    }
  })

  it('defers Ctrl+V (Latin and non-Latin) to native paste on plain-HTTP paired web without clipboard.readText', () => {
    Reflect.set(globalThis, '__ORCA_WEB_CLIENT__', true)
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)', clipboard: undefined }
    })

    const paste = vi.fn(async () => {})
    const copy = vi.fn(async () => {})
    const handlers = {
      selection: { anchor: { row: 0, column: 0 }, focus: { row: 0, column: 0 } },
      columns: 2,
      count: 2,
      copy,
      paste,
      save: vi.fn(async () => {}),
      edit: vi.fn(),
      clear: vi.fn(),
      cancel: vi.fn(),
      select: vi.fn(() => true),
      selectAll: vi.fn()
    }

    for (const chord of [
      { key: 'м', code: 'KeyV', ctrlKey: true },
      { key: 'v', code: 'KeyV', ctrlKey: true }
    ]) {
      const { event, preventDefault } = makeGridKeyEvent(chord)
      csvGridKeyDown(event, handlers)
      expect(preventDefault).not.toHaveBeenCalled()
    }
    expect(paste).not.toHaveBeenCalled()

    const { event: copyEvent, preventDefault: copyPrevent } = makeGridKeyEvent({
      key: 'с',
      code: 'KeyC',
      ctrlKey: true
    })
    csvGridKeyDown(copyEvent, handlers)
    expect(copyPrevent).toHaveBeenCalledTimes(1)
    expect(copy).toHaveBeenCalledTimes(1)
  })

  it('handles non-Latin Ctrl+V programmatically when desktop Electron clipboard read is available', () => {
    Reflect.deleteProperty(globalThis, '__ORCA_WEB_CLIENT__')
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }
    })

    const paste = vi.fn(async () => {})
    const { event, preventDefault } = makeGridKeyEvent({ key: 'м', code: 'KeyV', ctrlKey: true })
    csvGridKeyDown(event, {
      selection: { anchor: { row: 0, column: 0 }, focus: { row: 0, column: 0 } },
      columns: 2,
      count: 2,
      copy: vi.fn(async () => {}),
      paste,
      save: vi.fn(async () => {}),
      edit: vi.fn(),
      clear: vi.fn(),
      cancel: vi.fn(),
      select: vi.fn(() => true),
      selectAll: vi.fn()
    })

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(paste).toHaveBeenCalledTimes(1)
  })
})
