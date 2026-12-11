// A paste key the remote desktop held for Electron's async clipboard read, handed back to the page when
// there was nothing to push. The replayed key comes back through before-input-event; the one replay
// expected within REPLAY_WINDOW_MS passes through untouched instead of being held again.
const REPLAY_WINDOW_MS = 1_000

type KeyTarget = Pick<Electron.WebContents, 'isDestroyed' | 'sendInputEvent'>

export function createHeldPasteKeys(guest: KeyTarget, now: () => number) {
  let pending = 0
  let until = 0
  return {
    replay(input: Electron.Input): void {
      if (guest.isDestroyed()) {
        return
      }
      pending += 1
      until = now() + REPLAY_WINDOW_MS
      const modifiers: Electron.KeyboardInputEvent['modifiers'] = []
      if (input.shift) {
        modifiers.push('shift')
      }
      if (input.control) {
        modifiers.push('control')
      }
      if (input.meta) {
        modifiers.push('meta')
      }
      guest.sendInputEvent({ type: 'keyDown', keyCode: input.key, modifiers })
    },
    /** True for the replayed key itself: let it through. */
    takeReplay(): boolean {
      if (pending === 0) {
        return false
      }
      if (now() > until) {
        pending = 0
        return false
      }
      pending -= 1
      return true
    }
  }
}
