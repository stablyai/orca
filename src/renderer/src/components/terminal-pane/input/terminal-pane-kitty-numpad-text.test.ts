// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { dispatchImeInput, openKittyPane } from './terminal-pane-input-test-harness'

const ELECTRON_MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36'
const ELECTRON_WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Electron/39.0.0 Safari/537.36'

type Key = { key: string; code: string; keyCode: number; ctrlKey?: boolean }
type KeyStep = Key & { type: 'keydown' | 'keyup'; repeat?: boolean }

const press = (key: Key): KeyStep => ({ ...key, type: 'keydown' })
const repeat = (key: Key): KeyStep => ({ ...key, type: 'keydown', repeat: true })
const release = (key: Key): KeyStep => ({ ...key, type: 'keyup' })

const FIVE: Key = { key: '5', code: 'Numpad5', keyCode: 101 }
const PLUS: Key = { key: '+', code: 'NumpadAdd', keyCode: 107 }
const DECIMAL_COMMA: Key = { key: ',', code: 'NumpadDecimal', keyCode: 110 }
const ENTER: Key = { key: 'Enter', code: 'NumpadEnter', keyCode: 13 }
const SEVEN_WITHOUT_NUM_LOCK: Key = { key: 'Home', code: 'Numpad7', keyCode: 36 }

// Flag 1 disambiguates (all the Cursor CLI asks for), 2 adds repeats and releases, 8 reports every key as an escape code.
const BYTES_BY_FLAGS_AND_KEYS: { flags: number; keys: KeyStep[]; bytes: string[] }[] = [
  { flags: 1, keys: [press(FIVE), repeat(FIVE), release(FIVE)], bytes: ['5', '5'] },
  {
    flags: 3,
    keys: [press(FIVE), repeat(FIVE), release(FIVE)],
    bytes: ['5', '5', '\x1b[57404;1:3u']
  },
  // Ctrl let go while 5 is still held.
  {
    flags: 3,
    keys: [press({ ...FIVE, ctrlKey: true }), repeat(FIVE), release(FIVE)],
    bytes: ['\x1b[57404;5u', '5', '\x1b[57404;1:3u']
  },
  { flags: 1, keys: [press(DECIMAL_COMMA), press(PLUS)], bytes: [',', '+'] },
  {
    flags: 1,
    keys: [press(ENTER), press(SEVEN_WITHOUT_NUM_LOCK)],
    bytes: ['\x1b[57414u', '\x1b[H']
  },
  { flags: 9, keys: [press(FIVE)], bytes: ['\x1b[57404u'] }
]

function dispatch(textarea: HTMLTextAreaElement, type: string, step: KeyStep): boolean {
  const event = new KeyboardEvent(type, { ...step, bubbles: true, cancelable: true })
  // happy-dom drops charCode, which xterm reads from a keypress.
  Object.defineProperty(event, 'charCode', {
    value: type === 'keypress' ? step.key.charCodeAt(0) : 0
  })
  return textarea.dispatchEvent(event)
}

// Chromium follows a text keydown nobody cancelled with a keypress, then edits the field.
function typeKey(textarea: HTMLTextAreaElement, step: KeyStep): void {
  const typesText = step.type === 'keydown' && step.key.length === 1 && step.ctrlKey !== true
  if (!dispatch(textarea, step.type, step) || !typesText || !dispatch(textarea, 'keypress', step)) {
    return
  }
  dispatchImeInput(textarea, 'beforeinput', 'insertText', step.key)
  textarea.value += step.key
  dispatchImeInput(textarea, 'input', 'insertText', step.key)
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it.each([
  ['macOS, from the input event', ELECTRON_MAC_UA],
  ['Windows, from the keypress', ELECTRON_WINDOWS_UA]
])('sends keypad keys that type text as that text on %s (#49533)', async (_, userAgent) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)

  const sentByRow: string[][] = []
  for (const { flags, keys } of BYTES_BY_FLAGS_AND_KEYS) {
    const { sent, textarea } = await openKittyPane(`\x1b[>${flags}u`)
    for (const step of keys) {
      typeKey(textarea, step)
    }
    sentByRow.push(sent)
  }

  expect(sentByRow).toEqual(BYTES_BY_FLAGS_AND_KEYS.map(({ bytes }) => bytes))
})
