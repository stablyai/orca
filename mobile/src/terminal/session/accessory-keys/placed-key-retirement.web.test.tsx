// @vitest-environment happy-dom
// A built-in key's control can leave while its dock stays: the D-pad closes or loses its toolbar
// item, a turn flips the row and the toolbar, the ⋯ sheet hides, the user reorders the toolbar.
// react-native-web can still call a removed control's handlers, so each placed control retires
// exactly what it started, in the commit that removes it. These drive the real Pressables, the
// real repeat controller and the real keyboard hold release (item 3659: P, T-NS, G1–G7, G16–G18).
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TERMINAL_ACCESSORY_KEY_DEFINITIONS } from '../../key-input/terminal-key-definitions'
import {
  CUSTOM_TOOLBAR_ITEM_PREFIX,
  TERMINAL_TOOLBAR_ACTION_IDS,
  TERMINAL_TOOLBAR_MODIFIER_IDS
} from '../../key-input/terminal-toolbar-items'
import {
  LayoutProbe,
  PhaseMarker,
  click,
  componentProp,
  holdFor,
  key,
  keyDown,
  keyEvent,
  mountDock,
  mouseDown,
  mouseUp,
  openPad,
  padKey,
  phases,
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

const ITEMS = ['ctrl', 'escape', 'tab', 'backspace', 'arrowDown', 'dpad']
const without = (id: string) => ITEMS.filter((item) => item !== id)
type Handler = (event?: unknown) => void

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  unmountAll()
  vi.useRealTimers()
})

describe('positive controls', () => {
  it('P1: a pad ⌫ pointer hold sends at 450 ms, repeats every 45 ms, and stops on release', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const backspace = padKey('Backspace', dock.container)
    mouseDown(backspace)
    expect(await sendsOver(s, 440)).toBe(0)
    expect(await sendsOver(s, 20)).toBe(1)
    expect(await sendsOver(s, 140)).toBeGreaterThanOrEqual(3)
    mouseUp(backspace)
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  // PC-click: the <button>'s clicks during a keyboard hold send nothing; the next one sends.
  it('P2: a toolbar ⌫ Enter hold repeats, and only the click after its keyup sends', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    const backspace = key('Backspace', dock.container)
    keyDown(backspace, 'Enter')
    expect(s.delivered).toEqual([{ press: 1, bytes: '\x7f' }])
    click(backspace, 0)
    await holdFor(390)
    expect(s.delivered).toHaveLength(1)
    expect(await sendsOver(s, 210, 1)).toBeGreaterThanOrEqual(3)
    click(backspace, 0)
    expect(s.delivered.every((entry) => entry.press === 1)).toBe(true)
    keyEvent(backspace, 'keyup', 'Enter')
    expect(await sendsOver(s, 1000)).toBe(0)
    click(backspace, 0)
    await holdFor(5)
    expect(s.delivered.filter((entry) => entry.press !== 1)).toEqual([{ press: 2, bytes: '\x7f' }])
  })

  it('P4: a pad ⌫ tap and then a toolbar ⌫ tap each send once', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    for (const target of [padKey('Backspace', dock.container), key('Backspace', dock.container)]) {
      mouseDown(target)
      await holdFor(100)
      mouseUp(target)
      click(target, 1)
    }
    await holdFor(100)
    expect(s.delivered).toEqual([
      { press: 1, bytes: '\x7f' },
      { press: 2, bytes: '\x7f' }
    ])
  })

  it('T-NS: no arm key the dock makes starts with the lease prefix', async () => {
    const producers = [
      ...TERMINAL_ACCESSORY_KEY_DEFINITIONS.map((definition) => definition.id),
      ...TERMINAL_TOOLBAR_ACTION_IDS,
      ...TERMINAL_TOOLBAR_MODIFIER_IDS.map((id) => `latch:${id}`),
      'smart:',
      'latch',
      'paste',
      CUSTOM_TOOLBAR_ITEM_PREFIX
    ]
    expect(producers.filter((id) => id.startsWith('placed#'))).toEqual([])
    // Arming the D-pad button and a pad cell leaves both presses whole.
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const enter = padKey('Enter', dock.container)
    const dpad = key('D-pad', dock.container)
    act(() => componentProp<Handler>(dpad, 'onPressIn')())
    mouseDown(enter)
    await holdFor(100)
    mouseUp(enter)
    click(enter, 1)
    await holdFor(5)
    expect(s.delivered).toEqual([{ press: 1, bytes: '\r' }])
    // The D-pad button's own pointer release still counts: it closes the pad.
    const onPress = componentProp<Handler>(dpad, 'onPress')
    act(() => onPress({ type: 'click', nativeEvent: { detail: 1 } }))
    expect(dock.container.querySelector('[role="group"][aria-label="D-pad"]')).toBeNull()
  })
})

/** Removes the pad's or a key's control in one non-discrete commit, with `probe` in it. */
function removeWith(
  dock: ReturnType<typeof mountDock>,
  s: Session,
  removal: 'pad' | 'item' | 'flip' | 'sheet',
  probe: () => void,
  item = 'escape'
) {
  const extra = [
    createElement(LayoutProbe, { key: 'probe', read: probe }),
    createElement(PhaseMarker, { key: 'marker' })
  ]
  if (removal === 'pad' || removal === 'item') {
    s.fields.toolbarItemIds = without(removal === 'pad' ? 'dpad' : item)
    dock.rerender({ extra })
  } else if (removal === 'flip') {
    dock.rerender({ variant: 'phoneBar', extra })
    expect(dock.sameInstance()).toBe(true)
  } else {
    dock.rerender({ drawerShown: false, extra })
  }
}

describe('harness', () => {
  it('tells a flip that keeps the dock from a remount', () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'row' })
    dock.rerender({ variant: 'phoneBar' })
    expect(dock.sameInstance()).toBe(true)
    dock.rerender({ gone: true })
    dock.rerender({ gone: false, variant: 'row' })
    expect(dock.sameInstance()).toBe(false)
  })
})

describe('stale callbacks of a removed control', () => {
  it('G1: a removed pad ⌫ long press sends nothing; the retirement precedes the probe', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const backspace = padKey('Backspace', dock.container)
    const late = componentProp<Handler>(backspace, 'onLongPress')
    mouseDown(backspace)
    await holdFor(100)
    expect([s.preparedCount(), s.delivered.length]).toEqual([1, 0])
    removeWith(dock, s, 'pad', () => {
      late()
      phases.push(`probe sent ${String(s.delivered.length)}`)
    })
    expect(phases.filter((phase) => phase.startsWith('send'))).toEqual([])
    expect(phases.indexOf('probe sent 0')).toBeLessThan(phases.indexOf('passive'))
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it.each([
    ['G2 row ↑, flipped to the toolbar', 'row', 'Arrow Up', 'flip'],
    ['G3 sheet ⌫, hidden', 'sheet', 'Backspace', 'sheet']
  ] as const)('%s: its late long press sends nothing', async (_name, variant, label, removal) => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant, drawerShown: variant === 'sheet' ? true : undefined })
    const target = key(label, dock.container)
    const late = componentProp<Handler>(target, 'onLongPress')
    mouseDown(target)
    await holdFor(100)
    removeWith(dock, s, removal, () => late())
    expect(s.delivered).toEqual([])
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it("G5a: a closed pad ⌫'s stale Enter keyup never ends the toolbar ⌫ pointer hold", async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    keyDown(padKey('Backspace', dock.container), 'Enter')
    expect(s.delivered).toEqual([{ press: 1, bytes: '\x7f' }])
    const onPress = componentProp<Handler>(key('D-pad', dock.container), 'onPress')
    act(() => onPress({ type: 'click', nativeEvent: { detail: 0 } }))
    const backspace = key('Backspace', dock.container)
    mouseDown(backspace)
    expect(await sendsOver(s, 500, 2)).toBeGreaterThan(0)
    // react-native-web's leftover keyup listener for the closed key is on the document; the event
    // bubbles there from an element, as a real keyup does.
    keyEvent(document.body, 'keyup', 'Enter')
    expect(await sendsOver(s, 400, 2)).toBeGreaterThan(5)
    mouseUp(backspace)
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it.each([
    ['G5b press-in then long press', 'pressIn'],
    ['G5c accessibility press', 'press']
  ] as const)('%s of a removed pad ⌫ prepare and send nothing', async (_name, late) => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    const backspace = padKey('Backspace', dock.container)
    const handlers = {
      onPressIn: componentProp<Handler>(backspace, 'onPressIn'),
      onLongPress: componentProp<Handler>(backspace, 'onLongPress'),
      onPress: componentProp<Handler>(backspace, 'onPress')
    }
    mouseDown(backspace)
    await holdFor(10)
    removeWith(dock, s, 'pad', () => {
      if (late === 'pressIn') {
        const nativeEvent = new MouseEvent('mousedown')
        handlers.onPressIn({ type: 'mousedown', nativeEvent, currentTarget: backspace })
        handlers.onLongPress()
      } else {
        handlers.onPress({ type: 'click', nativeEvent: { detail: 0 } })
      }
    })
    expect([s.preparedCount(), s.delivered.length]).toEqual([0, 0])
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it.each([
    ['pad Enter', 'phoneBar', 'Enter', 'pad'],
    ['pad Interrupt', 'phoneBar', 'Interrupt terminal', 'pad'],
    ['toolbar Esc', 'phoneBar', 'Escape', 'item'],
    ['toolbar Tab', 'phoneBar', 'Tab', 'item'],
    ['row Esc', 'row', 'Escape', 'flip'],
    ['row Tab', 'row', 'Tab', 'flip'],
    ['sheet Esc', 'sheet', 'Escape', 'sheet'],
    ['sheet Tab', 'sheet', 'Tab', 'sheet']
  ] as const)('G16: a removed %s takes no late press', async (_n, variant, label, removal) => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant, drawerShown: variant === 'sheet' ? true : undefined })
    if (removal === 'pad') {
      openPad(dock.container)
    }
    const target = removal === 'pad' ? padKey(label, dock.container) : key(label, dock.container)
    const late = componentProp<Handler>(target, 'onPress')
    mouseDown(target)
    await holdFor(100)
    const item = label === 'Tab' ? 'tab' : 'escape'
    removeWith(dock, s, removal, () => late({ type: 'click', nativeEvent: { detail: 1 } }), item)
    // A late press sends synchronously, in the removal commit.
    expect(s.delivered).toEqual([])
    expect(await sendsOver(s, 1000)).toBe(0)
  })
})

/** A layout probe in the removal commit that logs whether the hold already stopped (G7). */
const holdProbe = (s: Session) => () =>
  phases.push(s.repeating() ? 'probe: repeating' : 'probe: stopped')

describe('removal, flip and phase', () => {
  it('G4 + G7: a row ⌫ pointer hold stops in the flip commit to the toolbar', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'row' })
    mouseDown(key('Backspace', dock.container))
    expect(await sendsOver(s, 600)).toBeGreaterThan(3)
    removeWith(dock, s, 'flip', holdProbe(s))
    expect(phases.slice(-2)).toEqual(['probe: stopped', 'passive'])
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  // A regression guard only: it was green on the pin too.
  it('G17a: a toolbar ↓ pointer hold stops in the flip commit to the row, pad closed', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    mouseDown(key('Arrow Down', dock.container))
    expect(await sendsOver(s, 600)).toBeGreaterThan(3)
    dock.rerender({ variant: 'row' })
    expect(dock.sameInstance()).toBe(true)
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it('G17b + G7: a pad ⌫ pointer hold stops in the flip commit to the row', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    openPad(dock.container)
    mouseDown(padKey('Backspace', dock.container))
    expect(await sendsOver(s, 600)).toBeGreaterThan(3)
    dock.rerender({
      variant: 'row',
      extra: [
        createElement(LayoutProbe, { key: 'probe', read: holdProbe(s) }),
        createElement(PhaseMarker, { key: 'marker' })
      ]
    })
    expect(phases.indexOf('probe: stopped')).toBeGreaterThanOrEqual(0)
    expect(phases.indexOf('probe: stopped')).toBeLessThan(phases.indexOf('passive'))
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it('G18a: a toolbar ↓ pointer hold survives a reorder and stops on its release', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    const down = key('Arrow Down', dock.container)
    mouseDown(down)
    expect(await sendsOver(s, 600)).toBeGreaterThan(3)
    s.fields.toolbarItemIds = ['arrowDown', ...without('arrowDown')]
    dock.rerender({})
    // The keyed control moves with its host: the pointer is still on the same <button>.
    expect(key('Arrow Down', dock.container)).toBe(down)
    expect(await sendsOver(s, 300)).toBeGreaterThan(3)
    mouseUp(down)
    expect(await sendsOver(s, 1000)).toBe(0)
  })

  it('G18b: a toolbar ↓ pointer hold stops in the commit that removes ↓ from the items', async () => {
    const s = session(ITEMS)
    const dock = mountDock(s, { variant: 'phoneBar' })
    mouseDown(key('Arrow Down', dock.container))
    expect(await sendsOver(s, 600)).toBeGreaterThan(3)
    removeWith(dock, s, 'item', holdProbe(s), 'arrowDown')
    expect(phases).toContain('probe: stopped')
    expect(await sendsOver(s, 1000)).toBe(0)
  })
})
