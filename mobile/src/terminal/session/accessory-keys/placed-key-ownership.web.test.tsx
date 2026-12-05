// @vitest-environment happy-dom
// Two controls can show one key (the toolbar ⌫ and the D-pad's), and the open keys share the
// dock's keyboard presses. Each placed control owns its own presses and holds under its own token:
// a release, recovery or lift ends only the hold of the press it belongs to, never a newer press
// of the same control or another control's. Scope cancels still end everything (item 3659, gates
// G6, G10, G12, G15, G9b, G14c and B-OK).
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { useKeyboardHoldRelease } from './use-keyboard-hold-release'
import {
  assertFocusKept,
  click,
  freshSends,
  holdFor,
  key,
  keyDown,
  keyEvent,
  mountDock,
  mouseDown,
  mouseUp,
  openPad,
  padKey,
  resizeWindow,
  sendsOver,
  session,
  unmountAll,
  type Session
} from './placed-key.test-fixture'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string, args?: Record<string, string>) =>
    fallback.replace(/{{(\w+)}}/g, (match, name) => args?.[name] ?? match)
}))
vi.mock('lucide-react-native', () => {
  const Icon = () => null
  return Object.fromEntries(
    [
      'BrushCleaning',
      'Check',
      'ChevronDown',
      'ChevronLeft',
      'ChevronRight',
      'ChevronUp',
      'Clipboard',
      'ClipboardPaste',
      'CornerDownLeft',
      'Delete',
      'Ellipsis',
      'GamepadDirectional',
      'History',
      'Image',
      'ListTree',
      'Lock',
      'LockOpen',
      'Monitor',
      'Paperclip',
      'Plus'
    ].map((name) => [name, Icon])
  )
})
vi.mock('./MobileSessionSmartKeys', () => ({ MobileSessionSmartKeys: () => null }))
vi.mock('./MobileTerminalHistorySheet', () => ({ MobileTerminalHistorySheet: () => null }))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerMediumImpact: () => {} }))
vi.mock('../../key-input/terminal-direction-pad-placement', () => {
  const DEFAULT_DIRECTION_PAD_PLACEMENT = { left: null, bottom: 10, locked: false }
  return {
    DEFAULT_DIRECTION_PAD_PLACEMENT,
    loadTerminalDirectionPadPlacement: async () => DEFAULT_DIRECTION_PAD_PLACEMENT,
    saveTerminalDirectionPadPlacement: async () => {}
  }
})

// A pass-through seam on the dock's keyboard hold release, so G15e can drop one key's gesture.
const seam = vi.hoisted(() => ({ hold: null as { drop: (id: string) => void } | null }))
vi.mock('./use-keyboard-hold-release', async (importOriginal) => {
  const actual = await importOriginal<{ useKeyboardHoldRelease: typeof useKeyboardHoldRelease }>()
  return {
    ...actual,
    useKeyboardHoldRelease: (...args: Parameters<typeof useKeyboardHoldRelease>) => {
      const hold = actual.useKeyboardHoldRelease(...args)
      seam.hold = hold
      return hold
    }
  }
})

const ITEMS = ['ctrl', 'escape', 'tab', 'backspace', 'arrowDown', 'dpad']

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  unmountAll()
  vi.useRealTimers()
})

/** A mouse tap: press, +100 ms, release and its click. */
async function tap(target: HTMLElement) {
  mouseDown(target)
  await holdFor(100)
  mouseUp(target)
  click(target, 1)
}
const pressSends = (s: Session, press: number) =>
  s.delivered.filter((entry) => entry.press === press).length

describe('two controls showing one key', () => {
  it("G6a: the pad ⌫'s long press holds after the toolbar ⌫ was pressed from the keyboard", async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const pad = padKey('Backspace', dock.container)
    const bar = key('Backspace', dock.container)
    mouseDown(pad)
    await holdFor(100)
    expect(s.preparedCount()).toBe(1)
    keyDown(bar, 'Enter')
    click(bar, 0)
    expect(s.delivered).toEqual([{ press: 2, bytes: '\x7f' }])
    await holdFor(360)
    assertFocusKept(bar)
    expect(pressSends(s, 1)).toBeGreaterThan(0)
    await holdFor(190)
    keyEvent(bar, 'keyup', 'Enter')
    expect(await sendsOver(s, 200, 1)).toBeGreaterThan(2)
    mouseUp(pad)
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it("G6b: the toolbar ⌫'s keyup ends its own hold and the pad ⌫'s long press still holds", async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const pad = padKey('Backspace', dock.container)
    const bar = key('Backspace', dock.container)
    mouseDown(pad)
    await holdFor(100)
    keyDown(bar, 'Enter')
    click(bar, 0)
    await holdFor(200)
    keyEvent(bar, 'keyup', 'Enter')
    expect(await sendsOver(s, 100, 2)).toBe(0)
    await holdFor(100)
    expect(await sendsOver(s, 300, 1)).toBeGreaterThan(3)
    mouseUp(pad)
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it('G15a: a pad ↑ tap leaves the toolbar ↓ keyboard hold repeating', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const down = key('Arrow Down', dock.container)
    keyDown(down, 'Enter')
    await tap(padKey('Arrow Up', dock.container))
    assertFocusKept(down)
    expect(pressSends(s, 2)).toBe(1)
    // The keydown's hold repeats from 400 ms.
    expect(await sendsOver(s, 600, 1)).toBeGreaterThan(3)
    keyEvent(down, 'keyup', 'Enter')
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it("G15b: a pad ⌫ tap leaves the toolbar ⌫'s keyboard hold and its click suppression whole", async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const bar = key('Backspace', dock.container)
    keyDown(bar, 'Enter')
    await tap(padKey('Backspace', dock.container))
    assertFocusKept(bar)
    expect(pressSends(s, 2)).toBe(1)
    keyEvent(bar, 'keydown', 'Enter', true)
    click(bar, 0)
    expect(freshSends(s, 2)).toBe(0)
    expect(await sendsOver(s, 600, 1)).toBeGreaterThan(3)
    keyEvent(bar, 'keyup', 'Enter')
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it("G15c: the pad ⌫'s late pointer release leaves the newer toolbar ↓ hold repeating", async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const pad = padKey('Backspace', dock.container)
    mouseDown(pad)
    expect(await sendsOver(s, 600, 1)).toBeGreaterThan(3)
    const down = key('Arrow Down', dock.container)
    keyDown(down, 'Enter')
    await holdFor(200)
    mouseUp(pad)
    assertFocusKept(down)
    expect(await sendsOver(s, 600, 2)).toBeGreaterThan(3)
    keyEvent(down, 'keyup', 'Enter')
    expect(await sendsOver(s, 1000)).toBe(0)
  })
})

describe('the open keys and the pad', () => {
  it("G12: the open keys' resize leaves the pad →'s keyboard press, so its held click sends nothing", async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar', dockHeight: 300 })
    openPad(dock.container)
    const right = padKey('Arrow Right', dock.container)
    keyDown(right, 'Enter')
    expect(s.delivered).toEqual([{ press: 1, bytes: '\x1b[C' }])
    resizeWindow(s)
    keyEvent(right, 'keydown', 'Enter', true)
    click(right, 0)
    await holdFor(5)
    expect(freshSends(s, 1)).toBe(0)
    keyEvent(right, 'keyup', 'Enter')
    await holdFor(5)
    click(right, 0)
    await holdFor(5)
    expect(freshSends(s, 1)).toBe(1)
  })

  it.each([
    ['with its gesture intact', false],
    ['after the seam drops only its own gesture', true]
  ])('G15e: a Shift+Tab press %s sends once and leaves the pad ⌫ repeating', async (_n, lose) => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar', dockHeight: 300 })
    openPad(dock.container)
    const shiftTab = key('Shift Tab', dock.container)
    act(() => shiftTab.focus())
    const pad = padKey('Backspace', dock.container)
    mouseDown(pad)
    expect(await sendsOver(s, 600, 1)).toBeGreaterThan(3)
    assertFocusKept(shiftTab)
    expect(s.repeating()).toBe(true)
    keyDown(shiftTab, ' ')
    if (lose) {
      act(() => seam.hold?.drop('shiftTab'))
    }
    keyEvent(shiftTab, 'keyup', ' ')
    if (!lose) {
      click(shiftTab, 0)
    }
    expect(s.delivered.filter((entry) => entry.bytes === '\x1b[Z')).toHaveLength(1)
    expect(await sendsOver(s, 300, 1)).toBeGreaterThan(3)
    mouseUp(pad)
    expect(await sendsOver(s, 1000)).toBe(0)
    // Its keyboard press doesn't swallow the next one.
    keyDown(shiftTab, ' ')
    expect(s.delivered.filter((entry) => entry.bytes === '\x1b[Z')).toHaveLength(2)
    keyEvent(shiftTab, 'keyup', ' ')
  })

  it("B-OK: the open keys' resize still ends the pad ⌫ hold and a pending Esc (R-OK, unchanged)", async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar', dockHeight: 300 })
    openPad(dock.container)
    mouseDown(padKey('Backspace', dock.container))
    expect(await sendsOver(s, 600, 1)).toBeGreaterThan(3)
    s.defer('\x1b')
    click(key('Escape', dock.container), 0)
    resizeWindow(s)
    expect(await sendsOver(s, 1000)).toBe(0)
    await s.resolve()
    expect(s.delivered.filter((entry) => entry.bytes === '\x1b')).toEqual([])
  })
})

describe('deliveries and scope', () => {
  // The Esc's own post-await recheck decides it, after the session repeat started over it. Its
  // preconditions don't depend on that repeat's sends, which G9b-live proves apart.
  it('G9b: a toolbar Esc parked before a pad ⌫ hold starts is still delivered', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    s.defer('\x1b')
    click(key('Escape', dock.container), 0)
    expect([s.parked(), s.delivered.length]).toEqual([1, 0])
    const starts = s.repeatStarts()
    mouseDown(padKey('Backspace', dock.container))
    await holdFor(500)
    // The pad's long press started the session repeat exactly once, with the Esc still parked.
    expect([s.repeatStarts() - starts, s.parked()]).toEqual([1, 1])
    await s.resolve()
    expect(s.rechecked).toEqual([{ press: 1, bytes: '\x1b', current: expect.any(Boolean) }])
    expect(s.delivered.filter((entry) => entry.bytes === '\x1b')).toEqual([
      { press: 1, bytes: '\x1b' }
    ])
  })

  it('G9b-live: a pad ⌫ hold over a parked toolbar Esc repeats and stops on release', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    s.defer('\x1b')
    click(key('Escape', dock.container), 0)
    const pad = padKey('Backspace', dock.container)
    mouseDown(pad)
    expect(await sendsOver(s, 600, 2)).toBeGreaterThan(3)
    mouseUp(pad)
    expect(await sendsOver(s, 1000)).toBe(0)
    await s.resolve()
  })

  it('G10a: unmounting the row drops its pending Esc, through one global cancel', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'row' })
    s.defer('\x1b')
    click(key('Escape', dock.container), 0)
    expect(s.cancels).not.toHaveBeenCalled()
    dock.rerender({ gone: true })
    expect(s.cancels).toHaveBeenCalledTimes(1)
    await s.resolve()
    expect(s.delivered).toEqual([])
  })

  it('G10b: a scope change ends a row ⌫ pointer hold', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'row' })
    mouseDown(key('Backspace', dock.container))
    expect(await sendsOver(s, 600)).toBeGreaterThan(3)
    act(() => s.changeScope())
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it('G14c: a scope change drops a pending sheet Esc', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'sheet', drawerShown: true })
    s.defer('\x1b')
    click(key('Escape', dock.container), 0)
    act(() => s.changeScope())
    await s.resolve()
    expect(s.delivered).toEqual([])
  })
})
