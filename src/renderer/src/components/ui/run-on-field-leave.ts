import { isAgentInputMovingFocus } from '@/components/browser-pane/host-guest/input/agent-input-focus-guard'

/** Runs `onLeave` for a blur inside Orca. An app switch keeps the field active for the return, so it waits. */
export function runOnFieldLeave(
  field: HTMLElement,
  onLeave: () => void,
  onAppSwitch?: () => (() => void) | void
): void {
  const doc = field.ownerDocument
  const view = doc.defaultView
  if (!view || doc.activeElement !== field || doc.hasFocus()) {
    onLeave()
    return
  }
  // A click into a browser page first looks like an app switch; a second window blur then finds the page active.
  const waiting = new AbortController()
  const { signal } = waiting
  const onReturn = isAgentInputMovingFocus() ? undefined : onAppSwitch?.()
  let finished = false
  const finish = (): void => {
    if (finished) {
      return
    }
    finished = true
    waiting.abort()
    onReturn?.()
  }
  field.addEventListener('focus', finish, { signal })
  view.addEventListener(
    'focus',
    () => {
      if (!field.isConnected) {
        finish()
      } else if (doc.activeElement !== field && !isAgentInputMovingFocus()) {
        finish()
        onLeave()
      }
    },
    { signal }
  )
  view.addEventListener(
    'blur',
    () => {
      if (!field.isConnected) {
        finish()
      } else if (doc.activeElement?.tagName === 'WEBVIEW' && !isAgentInputMovingFocus()) {
        finish()
        onLeave()
      }
    },
    { signal }
  )
}
