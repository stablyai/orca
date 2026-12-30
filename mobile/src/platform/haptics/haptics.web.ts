import type { BridgeHapticsKind } from '../../mobile-web-shell/bridge/native-capabilities/bridge-haptics-notify'

// Ask native through a notify: Expo’s web fallback clicks a hidden checkbox on iOS, disrupting long presses. No reply slot is needed.
// Publish outside React for plain-function callers; ungranted haptics stay quiet to avoid logging every list tap.
type HapticsNotifier = (kind: BridgeHapticsKind) => boolean

let post: HapticsNotifier = () => false

export function publishHapticsNotifier(notify: HapticsNotifier): void {
  post = notify
}

// A destructive confirm often starts a send that ticks in the same press; the press buzzes once.
let pressBuzzed = false

export function triggerMediumImpact(): void {
  post('mediumImpact')
  pressBuzzed = true
  queueMicrotask(() => {
    pressBuzzed = false
  })
}

export function triggerSelection(): void {
  if (!pressBuzzed) {
    post('selection')
  }
}

export function triggerSuccess(): void {
  post('success')
}

export function triggerError(): void {
  post('error')
}

export function triggerEdgeBump(): void {
  post('edgeBump')
}

// The bridge's kinds are closed (older shells reject new ones), so these ride the nearest kind.
export function triggerStep(_rapid = false): void {
  post('selection')
}

export function triggerSnap(): void {
  post('edgeBump')
}

export function triggerWarning(): void {}
