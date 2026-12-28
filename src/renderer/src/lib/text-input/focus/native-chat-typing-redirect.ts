import { keyTokenFromInput } from '../../../../../shared/keybindings/input-key-identities'
import { shortcutProducesText } from '#shared/keybindings/text-input-shortcut-policy'

const previews = new Map<string, symbol>()

/** Body focus during a tab preview does not mean the user wants to edit its draft. */
export function pauseNativeChatRedirect(tabId: string): () => void {
  const token = Symbol()
  previews.set(tabId, token)
  return () => {
    if (previews.get(tabId) === token) {
      previews.delete(tabId)
    }
  }
}

export function isNativeChatRedirectPaused(tabId: string): boolean {
  return previews.has(tabId)
}

export type KeyboardRedirectEvent = {
  key: string
  code?: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey?: boolean
  altKey?: boolean
  defaultPrevented: boolean
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean; keyCode?: number }
  getModifierState?: (key: 'AltGraph') => boolean
  target: EventTarget | null
}

// Plain pressables use only Space and Enter, so other keys may pass them to the chat's input.
const PRESSABLE_TARGET_SELECTOR = ['a[href]', 'button', '[role="button"]', 'summary'].join(',')

const KEY_OWNER_TARGET_SELECTOR = [
  'input',
  'select',
  'textarea',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="checkbox"]',
  '[role="combobox"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="textbox"]',
  '[data-native-chat-typing-redirect-ignore="true"]'
].join(',')

export function ownsNativeChatKeys(target: EventTarget | null): boolean {
  return targetMatches(target, KEY_OWNER_TARGET_SELECTOR)
}

// AltGr arrives as Ctrl+Alt on Windows/Linux and types characters (@, {, [, \); only plain Alt+key is a shortcut.
function isAltGraphTextKey(event: KeyboardRedirectEvent, isMac: boolean): boolean {
  return (
    !isMac &&
    !event.metaKey &&
    event.ctrlKey &&
    event.altKey === true &&
    (event.getModifierState?.('AltGraph') === true ||
      shortcutProducesText(
        {
          key: event.key,
          code: event.code,
          altKey: event.altKey,
          metaKey: event.metaKey
        },
        'win32'
      ))
  )
}

/** Whether the key enters text, wherever it is pressed; an IME may report no character. */
export function isNativeChatTextKey(event: KeyboardRedirectEvent, isMac: boolean): boolean {
  const altGraphText = isAltGraphTextKey(event, isMac)
  return (
    (!event.ctrlKey || altGraphText) &&
    !event.metaKey &&
    // Option types characters on macOS and AltGr on Windows/Linux; plain Alt+key is a shortcut.
    (event.altKey !== true || isMac || altGraphText) &&
    (event.key.length === 1 ||
      event.key === 'Process' ||
      (event.key === 'Unidentified' &&
        (event.keyCode === 229 || event.nativeEvent?.keyCode === 229)))
  )
}

export function shouldRedirectNativeChatTyping(
  event: KeyboardRedirectEvent,
  isMac: boolean
): boolean {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    !isNativeChatTextKey(event, isMac)
  ) {
    return false
  }
  if (ownsNativeChatKeys(event.target)) {
    return false
  }
  return event.key !== ' ' || !targetMatches(event.target, PRESSABLE_TARGET_SELECTOR)
}

export function shouldFocusNativeChatPaneFromPointerTarget(target: EventTarget | null): boolean {
  return !targetMatches(target, PRESSABLE_TARGET_SELECTOR) && !ownsNativeChatKeys(target)
}

/** Unmodified editing keys outside inputs focus without inserting; modified delete/cut chords remain with the target. */
export function shouldFocusNativeChatComposerFromEditingKey(event: KeyboardRedirectEvent): boolean {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey ||
    (event.key !== 'Backspace' && event.key !== 'Delete')
  ) {
    return false
  }
  return !ownsNativeChatKeys(event.target)
}

/** Focus input before the native paste following this platform chord arrives. */
export function shouldFocusNativeChatInputForPaste(
  event: KeyboardRedirectEvent,
  platform: NodeJS.Platform
): boolean {
  if (event.defaultPrevented || event.isComposing || event.altKey) {
    return false
  }
  const chord =
    platform === 'darwin'
      ? event.metaKey && !event.ctrlKey && keyTokenFromInput(event, platform) === 'V'
      : (event.ctrlKey && !event.metaKey && keyTokenFromInput(event, platform) === 'V') ||
        (event.shiftKey === true && !event.ctrlKey && !event.metaKey && event.key === 'Insert')
  return chord && !ownsNativeChatKeys(event.target)
}

function targetMatches(target: EventTarget | null, selector: string): boolean {
  return eventTargetElement(target)?.closest(selector) != null
}

function eventTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== 'object') {
    return null
  }
  const candidate = target as {
    nodeType?: number
    parentElement?: Element | null
    closest?: (selector: string) => Element | null
  }
  if (typeof candidate.closest === 'function') {
    return candidate as Element
  }
  return candidate.parentElement ?? null
}
