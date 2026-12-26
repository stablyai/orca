import {
  BROWSER_INPUT_GUARD,
  BROWSER_INPUT_GUARD_ACK
} from '../../../shared/browser/element-grab/browser-input-guard'
import {
  GRAB_NATIVE_KEY_POLICY,
  GRAB_NATIVE_KEY_REPORT,
  GRAB_CHORD_POLICY,
  GRAB_CHORD_REPORT,
  guestFocusTakesTyping,
  type GrabChordPolicy,
  type GrabNativeKeyPolicy
} from '../../../shared/browser/element-grab/browser-grab-native-keys'
import { keybindingMatchesInput } from '../../../shared/keybindings/matching-input'
import {
  isBrowserGuestToolKey,
  isBrowserGrabActionKey
} from '../../../shared/browser/element-grab/browser-grab-types'
import { layoutLetterFromKeyEvent } from '../../../shared/keybindings/layout-letter'

function pageHasTextSelection(): boolean {
  const selection = window.getSelection()
  return selection?.type === 'Range' && selection.toString().trim() !== ''
}

/** Installed before page scripts so eligible letters are consumed without replaying native input. */
export function installBrowserGuestNativeToolKeys(port: {
  on: (channel: string, listener: (payload: unknown) => void) => void
  send: (channel: string, payload: unknown) => void
}): () => void {
  let inputSuspended = true
  let guardRevision = 0
  let nativeToken: string | null = null
  let chordToken: string | null = null
  port.on(BROWSER_INPUT_GUARD, (payload) => {
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('token' in payload) ||
      typeof payload.token !== 'string' ||
      !('revision' in payload) ||
      typeof payload.revision !== 'number' ||
      !('suspended' in payload) ||
      typeof payload.suspended !== 'boolean' ||
      !('nativeToken' in payload) ||
      !(payload.nativeToken === null || typeof payload.nativeToken === 'string') ||
      !('chordToken' in payload) ||
      !(payload.chordToken === null || typeof payload.chordToken === 'string')
    ) {
      return
    }
    if (payload.revision >= guardRevision) {
      guardRevision = payload.revision
      inputSuspended = payload.suspended
      nativeToken = payload.nativeToken
      chordToken = payload.chordToken
    }
    port.send(BROWSER_INPUT_GUARD_ACK, {
      token: payload.token,
      revision: guardRevision,
      suspended: inputSuspended
    })
  })
  let policy: GrabNativeKeyPolicy | null = null
  let retiredNativeToken: string | null = null
  const retireNativePolicy = (): void => {
    retiredNativeToken = policy?.token ?? nativeToken
    policy = null
  }
  let chord: GrabChordPolicy | null = null
  port.on(GRAB_CHORD_POLICY, (payload) => {
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('token' in payload) ||
      typeof payload.token !== 'string' ||
      !('revision' in payload) ||
      typeof payload.revision !== 'number' ||
      !('enabled' in payload) ||
      typeof payload.enabled !== 'boolean' ||
      !('grabBindings' in payload) ||
      !Array.isArray(payload.grabBindings) ||
      !payload.grabBindings.every((key) => typeof key === 'string') ||
      !('outsideFieldBindings' in payload) ||
      !Array.isArray(payload.outsideFieldBindings) ||
      !payload.outsideFieldBindings.every((key) => typeof key === 'string') ||
      !('platform' in payload) ||
      !['darwin', 'linux', 'win32'].includes(String(payload.platform))
    ) {
      return
    }
    chord = {
      token: payload.token,
      revision: payload.revision,
      enabled: payload.enabled,
      grabBindings: payload.grabBindings,
      outsideFieldBindings: payload.outsideFieldBindings,
      platform:
        payload.platform === 'darwin' ? 'darwin' : payload.platform === 'win32' ? 'win32' : 'linux'
    }
    port.send(GRAB_CHORD_REPORT, { token: chord.token, revision: chord.revision, ready: true })
  })
  port.on(GRAB_NATIVE_KEY_POLICY, (payload) => {
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('token' in payload) ||
      !('revision' in payload) ||
      !('enabled' in payload) ||
      typeof payload.token !== 'string' ||
      typeof payload.revision !== 'number' ||
      typeof payload.enabled !== 'boolean' ||
      ('paletteKeys' in payload && typeof payload.paletteKeys !== 'boolean')
    ) {
      return
    }
    if (
      payload.enabled &&
      (payload.token === retiredNativeToken || payload.token !== nativeToken)
    ) {
      return
    }
    policy = {
      token: payload.token,
      revision: payload.revision,
      enabled: payload.enabled,
      paletteKeys: !('paletteKeys' in payload) || payload.paletteKeys !== false
    }
    port.send(GRAB_NATIVE_KEY_REPORT, { ...policy, ready: true })
  })
  window.addEventListener(
    'keydown',
    (event) => {
      if (inputSuspended) {
        return
      }
      const currentChord = chord
      if (
        currentChord?.enabled &&
        currentChord.token === chordToken &&
        event.isTrusted &&
        !event.repeat &&
        !event.isComposing &&
        event.key !== 'Dead' &&
        event.key !== 'Process' &&
        event.keyCode !== 229 &&
        !event.getModifierState('AltGraph') &&
        !guestFocusTakesTyping() &&
        !/^(Alt|Control|Meta|Shift)$/.test(event.key)
      ) {
        const input = {
          key: event.key,
          code: event.code,
          control: event.ctrlKey,
          meta: event.metaKey,
          alt: event.altKey,
          shift: event.shiftKey
        }
        const matchesInput = (binding: string): boolean =>
          keybindingMatchesInput(binding, input, currentChord.platform)
        // Native Copy keeps the selection even when rebound to Copy Page URL.
        if (
          (currentChord.outsideFieldBindings.some(matchesInput) &&
            (!matchesInput('Mod+C') || window.getSelection()?.isCollapsed !== false)) ||
          (currentChord.grabBindings.some(matchesInput) && !pageHasTextSelection())
        ) {
          event.preventDefault()
          event.stopImmediatePropagation()
          port.send(GRAB_CHORD_REPORT, {
            token: currentChord.token,
            revision: currentChord.revision,
            input
          })
          return
        }
      }
      if (
        !policy?.enabled ||
        policy.token !== nativeToken ||
        !event.isTrusted ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.altKey ||
        event.getModifierState('AltGraph') ||
        guestFocusTakesTyping()
      ) {
        return
      }
      const isMac = chord?.platform === 'darwin'
      const primaryMod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (primaryMod && !event.shiftKey && !event.repeat) {
        const cutKey = layoutLetterFromKeyEvent(event)
        if (cutKey === 'x' && !pageHasTextSelection()) {
          event.preventDefault()
          event.stopImmediatePropagation()
          port.send(GRAB_NATIVE_KEY_REPORT, {
            token: policy.token,
            revision: policy.revision,
            key: 'cut'
          })
        }
        return
      }
      if (event.ctrlKey || event.metaKey || event.shiftKey) {
        return
      }
      const key = layoutLetterFromKeyEvent(event)
      if (
        !isBrowserGuestToolKey(key) ||
        (policy.paletteKeys === false && !isBrowserGrabActionKey(key))
      ) {
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat || isBrowserGrabActionKey(key)) {
        port.send(GRAB_NATIVE_KEY_REPORT, { token: policy.token, revision: policy.revision, key })
      }
    },
    true
  )
  return retireNativePolicy
}
