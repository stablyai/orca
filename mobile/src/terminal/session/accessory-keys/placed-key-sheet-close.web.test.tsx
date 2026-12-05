// @vitest-environment happy-dom
// The ⋯ sheet's key row unmounts when the drawer's hide finishes. Its keys retire their own
// presses in that commit, so the sheet no longer cancels the session: a toolbar or pad press in
// progress keeps its hold, and a sheet send already accepted is delivered (item 3659 S3: G11, G14,
// G14b). G11 proves only that mechanism; whether a press can reach the toolbar while a real sheet
// closes is N3's.
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  LayoutProbe,
  PhaseMarker,
  click,
  componentProp,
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

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  unmountAll()
  vi.useRealTimers()
})

/** The ⋯ sheet's row in the drawer stub: the header's close keeps it mounted while it hides. */
function openSheet(s: Session) {
  const sheet = mountDock(s, { variant: 'sheet', drawerShown: true })
  return {
    container: sheet.container,
    /** The hide finished: the drawer unmounts the row in a non-discrete commit. */
    finishHide: (probe?: () => void) =>
      sheet.rerender({
        drawerShown: false,
        extra: probe
          ? [
              createElement(LayoutProbe, { key: 'probe', read: probe }),
              createElement(PhaseMarker, { key: 'marker' })
            ]
          : null
      })
  }
}
const holdProbe = (s: Session) => () =>
  phases.push(s.repeating() ? 'probe: repeating' : 'probe: stopped')

it("G11: a pad ↓ press in progress as the sheet's hide finishes keeps its hold", async () => {
  const s = session(ITEMS)
  const toolbar = mountDock(s, { variant: 'phoneBar' })
  openPad(toolbar.container)
  const sheet = openSheet(s)
  // The header closed the sheet: it stays mounted until its hide finishes.
  const down = padKey('Arrow Down', toolbar.container)
  mouseDown(down)
  await holdFor(100)
  expect(s.preparedCount()).toBe(1)
  sheet.finishHide()
  expect(await sendsOver(s, 500, 1)).toBeGreaterThan(3)
  mouseUp(down)
  expect(await sendsOver(s, 1000)).toBe(0)
})

it.each([
  ['a pointer hold on ⌫', 'Backspace', 'pointer'],
  ['a keyboard hold on ↑', 'Arrow Up', 'keyboard']
] as const)('G14: %s in the sheet stops as its hide removes it', async (_n, label, by) => {
  const s = session(ITEMS)
  const sheet = openSheet(s)
  const target = key(label, sheet.container)
  if (by === 'pointer') {
    mouseDown(target)
  } else {
    keyDown(target, 'Enter')
  }
  expect(await sendsOver(s, 600)).toBeGreaterThan(3)
  sheet.finishHide(holdProbe(s))
  expect(phases.filter((phase) => !phase.startsWith('send'))).toEqual(['probe: stopped', 'passive'])
  expect(await sendsOver(s, 1000)).toBe(0)
})

it.each(['Escape', 'Tab'])('G14: a hidden sheet %s takes no late press', async (label) => {
  const s = session(ITEMS)
  const sheet = openSheet(s)
  const target = key(label, sheet.container)
  const late = componentProp<(event: unknown) => void>(target, 'onPress')
  mouseDown(target)
  await holdFor(100)
  sheet.finishHide(() => late({ type: 'click', nativeEvent: { detail: 1 } }))
  // A late press sends synchronously, in the hide's commit.
  expect(s.delivered).toEqual([])
  expect(await sendsOver(s, 1000)).toBe(0)
})

// The recorded change: a sheet send accepted before the hide is no longer dropped with the sheet.
it('G14b: a sheet Esc accepted before the hide is delivered', async () => {
  const s = session(ITEMS)
  const sheet = openSheet(s)
  s.defer('\x1b')
  click(key('Escape', sheet.container), 0)
  sheet.finishHide()
  await s.resolve()
  expect(s.delivered).toEqual([{ press: 1, bytes: '\x1b' }])
})
