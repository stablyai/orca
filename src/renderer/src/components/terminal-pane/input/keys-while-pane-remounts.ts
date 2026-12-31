import { notifyTerminalInputNotSent } from './terminal-input-not-sent-notice'

const REMOUNT_LIMIT_MS = 5_000
const KEY_EVENTS = ['keydown', 'keypress', 'keyup'] as const

function copyOf(event: KeyboardEvent): KeyboardEvent {
  const { type, key, code, location, repeat, keyCode, charCode } = event
  const { ctrlKey, shiftKey, altKey, metaKey } = event
  return new KeyboardEvent(type, {
    key,
    code,
    location,
    repeat,
    keyCode,
    charCode,
    ctrlKey,
    shiftKey,
    altKey,
    metaKey,
    bubbles: true,
    cancelable: true,
    composed: true
  })
}

/** As the browser does for a real key: a handled keydown has no keypress, an unhandled keypress inserts text. */
function typeInto(helper: Element, events: KeyboardEvent[]): void {
  let handled = false
  for (const event of events) {
    if (event.type === 'keypress' && handled) {
      continue
    }
    const goesOn = helper.dispatchEvent(event)
    if (event.type === 'keydown') {
      handled = !goesOn
    } else if (event.type === 'keypress' && goesOn && event.charCode >= 32) {
      document.execCommand('insertText', false, String.fromCodePoint(event.charCode))
    }
  }
}

/** True when the keyboard is in a terminal of this tab, not in its chat or another field. */
export function tabTerminalHasKeyboard(tabId: string): boolean {
  const root = globalThis.document?.activeElement
    ?.closest('.xterm')
    ?.closest('[data-terminal-tab-id]')
  return root?.getAttribute('data-terminal-tab-id') === tabId
}

/**
 * A backend restart rebuilds the pane, and until the new one takes the keyboard keys land on the page.
 * They are typed into it once it does. If it never does, the rest of the line is refused with the notice.
 */
export function holdKeysWhilePaneRemounts(tabId: string, ptyId: string | null): void {
  let held: KeyboardEvent[] = []
  const hold = (event: KeyboardEvent): void => {
    if (event.target === document.body && !event.defaultPrevented && !event.isComposing) {
      held.push(copyOf(event))
    }
  }
  const finish = (): void => {
    stop()
    const helper = tabTerminalHasKeyboard(tabId) ? document.activeElement : null
    if (helper) {
      // After the mount that moved the keyboard here, and before any newer key.
      queueMicrotask(() => typeInto(helper, held))
    } else if (held.some(({ type }) => type === 'keydown')) {
      held = []
      if (ptyId) {
        window.api.pty.refuseUnboundInput?.(ptyId, { endsLine: false })
      }
      notifyTerminalInputNotSent(tabId)
    }
  }
  const timer = setTimeout(finish, REMOUNT_LIMIT_MS)
  const stop = (): void => {
    clearTimeout(timer)
    KEY_EVENTS.forEach((type) => window.removeEventListener(type, hold))
    document.removeEventListener('focusin', finish)
  }
  KEY_EVENTS.forEach((type) => window.addEventListener(type, hold))
  document.addEventListener('focusin', finish)
}
