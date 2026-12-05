// @vitest-environment happy-dom
// Closing the D-pad, or removing its toolbar item, retires only the pad's own keys' presses (their
// leases). It no longer cancels every repeat and pending send on the session, so a toolbar hold,
// a keyboard-held toolbar key and an accepted pad send all outlive it (item 3659 S2: G8, G9, G13,
// G19).
import { act, createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  LayoutProbe,
  PhaseMarker,
  click,
  componentProp,
  freshSends,
  holdFor,
  key,
  keyDown,
  mountDock,
  mouseDown,
  mouseUp,
  openPad,
  padKey,
  phases,
  sendsOver,
  session,
  unmountAll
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
const WITHOUT_PAD = ITEMS.filter((item) => item !== 'dpad')

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  unmountAll()
  vi.useRealTimers()
})

const closePadByButton = (container: HTMLElement) => {
  const onPress = componentProp<(event: unknown) => void>(key('D-pad', container), 'onPress')
  act(() => onPress({ type: 'click', nativeEvent: { detail: 0 } }))
}

it('G8: closing the pad leaves a toolbar ↓ pointer hold repeating', async () => {
  const s = session(ITEMS)
  const dock = mountDock(s, { variant: 'phoneBar' })
  openPad(dock.container)
  const down = key('Arrow Down', dock.container)
  mouseDown(down)
  expect(await sendsOver(s, 600)).toBeGreaterThan(3)
  closePadByButton(dock.container)
  expect(await sendsOver(s, 300)).toBeGreaterThan(5)
  mouseUp(down)
  expect(await sendsOver(s, 1000)).toBe(0)
})

it('G9: a pad Enter send accepted before the pad closes is delivered once', async () => {
  const s = session(ITEMS)
  const dock = mountDock(s, { variant: 'phoneBar' })
  openPad(dock.container)
  s.defer('\r')
  const enter = padKey('Enter', dock.container)
  mouseDown(enter)
  await holdFor(100)
  mouseUp(enter)
  click(enter, 1)
  closePadByButton(dock.container)
  await s.resolve()
  expect(s.delivered).toEqual([{ press: 1, bytes: '\r' }])
})

it("G13: removing the untouched pad leaves the toolbar ⌫'s keyboard hold to its own blur", async () => {
  const s = session(ITEMS)
  const dock = mountDock(s, { variant: 'phoneBar' })
  openPad(dock.container)
  const bar = key('Backspace', dock.container)
  keyDown(bar, 'Enter')
  s.fields.toolbarItemIds = WITHOUT_PAD
  dock.rerender({})
  expect(await sendsOver(s, 600, 1)).toBeGreaterThan(3)
  act(() => {
    window.dispatchEvent(new Event('blur'))
  })
  expect(await sendsOver(s, 500)).toBe(0)
  click(bar, 0)
  await holdFor(5)
  expect(freshSends(s, 1)).toBe(1)
})

it('G19: under StrictMode a pad ⌫ hold sends, releases, and retires in its removal commit', async () => {
  const s = session(ITEMS)
  const dock = mountDock(s, { variant: 'phoneBar' }, { strict: true })
  openPad(dock.container)
  const first = padKey('Backspace', dock.container)
  mouseDown(first)
  expect(await sendsOver(s, 600)).toBeGreaterThan(3)
  mouseUp(first)
  expect(await sendsOver(s, 1000)).toBe(0)
  mouseDown(padKey('Backspace', dock.container))
  expect(await sendsOver(s, 600)).toBeGreaterThan(3)
  const cancels = s.cancels.mock.calls.length
  phases.length = 0
  s.fields.toolbarItemIds = WITHOUT_PAD
  const probe = () => phases.push(s.repeating() ? 'probe: repeating' : 'probe: stopped')
  dock.rerender({
    extra: [
      createElement(LayoutProbe, { key: 'probe', read: probe }),
      createElement(PhaseMarker, { key: 'marker' })
    ]
  })
  expect(dock.sameInstance()).toBe(true)
  // StrictMode replays the probe's and marker's effects once; each phase stays in order.
  const order = new Set(phases.filter((phase) => !phase.startsWith('send')))
  expect([...order]).toEqual(['probe: stopped', 'passive'])
  expect(s.cancels.mock.calls.length - cancels).toBe(0)
  expect(await sendsOver(s, 1000)).toBe(0)
})
