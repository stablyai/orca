import { hostOs } from '../../../../platform/host-os'
import { primaryModifierKey } from '../../../../platform/keyboard/primary-modifier-key'

type SubmitKey = Pick<
  KeyboardEvent,
  | 'key'
  | 'code'
  | 'isComposing'
  | 'keyCode'
  | 'shiftKey'
  | 'altKey'
  | 'metaKey'
  | 'ctrlKey'
  | 'repeat'
  | 'defaultPrevented'
  | 'preventDefault'
>

type ChatSubmitPolicy = {
  enterToSend: boolean
  composing: boolean
  dictating: boolean
  submit: (alternate: boolean) => void
}

export function submitMobileChatHardwareReturn(options: ChatSubmitPolicy): void {
  if (options.enterToSend && !options.composing && !options.dictating) {
    options.submit(false)
  }
}

export function submitMobileChatKeyboardEvent(
  key: SubmitKey,
  options: ChatSubmitPolicy & {
    requiresNativeHardwareReturn?: boolean
    primaryModifier: 'Meta' | 'Control'
  }
): void {
  if (
    key.defaultPrevented ||
    key.key !== 'Enter' ||
    key.isComposing ||
    key.keyCode === 229 ||
    options.composing ||
    options.dictating ||
    key.shiftKey ||
    key.altKey
  ) {
    return
  }
  const alternate =
    options.primaryModifier === 'Meta' ? key.metaKey && !key.ctrlKey : key.ctrlKey && !key.metaKey
  // iOS needs UIKit provenance; Android's soft keyboard has no physical code.
  const hardwareReturn =
    !options.requiresNativeHardwareReturn && (key.code === 'Enter' || key.code === 'NumpadEnter')
  if (!alternate && !(options.enterToSend && hardwareReturn && !key.metaKey && !key.ctrlKey)) {
    return
  }
  key.preventDefault()
  if (!key.repeat) {
    options.submit(alternate)
  }
}

type HardwareComposerField = {
  enterToSend: boolean
  composing: boolean
  dictating: boolean
  submit: (alternate: boolean) => void
}

/** True when this key already sent. iOS hardware Return is a UIKit command, not this event. */
export function takeHardwareComposerKey(key: SubmitKey, field: HardwareComposerField): boolean {
  submitMobileChatKeyboardEvent(key, {
    ...field,
    requiresNativeHardwareReturn: hostOs() === 'ios',
    primaryModifier: primaryModifierKey()
  })
  return key.defaultPrevented
}

export function sendHardwareComposerReturn(field: HardwareComposerField): void {
  submitMobileChatHardwareReturn(field)
}

/** The native shell reads this attribute on the focused element, which is the editor, not a textarea. */
export function writeHardwareEnterEnabled(field: HTMLElement, enabled: boolean): void {
  const next = String(enabled)
  if (field.getAttribute('data-orca-hardware-enter-to-send') === next) {
    return
  }
  field.setAttribute('data-orca-hardware-enter-to-send', next)
  document.dispatchEvent(new Event('orca-chat-keyboard-policy'))
}

export function bindHardwareEnterField(dom: HTMLElement, onReturn: () => void): () => void {
  const listener = () => {
    if (document.activeElement === dom) {
      onReturn()
    }
  }
  dom.addEventListener('orca-chat-hardware-return', listener)
  return () => dom.removeEventListener('orca-chat-hardware-return', listener)
}
