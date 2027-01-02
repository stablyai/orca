import { isAgentInputMovingFocus } from '@/components/browser-pane/host-guest/input/agent-input-focus-guard'

/** Runs `onLeave` for a blur inside Orca. An app switch keeps the field active for the return, so it waits. */
export function runOnFieldLeave(field: HTMLElement, onLeave: () => void): void {
  const doc = field.ownerDocument
  const view = doc.defaultView
  if (!view || doc.activeElement !== field || doc.hasFocus()) {
    onLeave()
    return
  }
  // A click into a browser page first looks like an app switch; a second window blur then finds the page active.
  const waiting = new AbortController()
  const { signal } = waiting
  field.addEventListener('focus', () => waiting.abort(), { signal })
  view.addEventListener(
    'blur',
    () => {
      if (!field.isConnected) {
        waiting.abort()
      } else if (doc.activeElement?.tagName === 'WEBVIEW' && !isAgentInputMovingFocus()) {
        waiting.abort()
        onLeave()
      }
    },
    { signal }
  )
}
