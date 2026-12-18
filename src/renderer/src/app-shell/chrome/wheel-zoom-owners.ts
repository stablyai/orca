// Regions that zoom themselves on Ctrl+wheel (e.g. chat visuals). Electron still emits `zoom-changed`
// for that gesture and main forwards it as an app zoom command tagged `wheel`; while the pointer is on an
// owner, that command is dropped before fan-out, so no app surface (UI, chat, editor, terminal) zooms too.
// Pointer enter/leave on the owner's host element cannot be forged by content inside it.

// Owner and app agree on the same rule, so a gesture racing the pointer's exit is handled exactly once.
// The frame message and main's command arrive ~1 ms apart; a short grace keeps that race covered while
// limiting how long a fresh gesture elsewhere can be mistaken for the visual's.
const LEAVE_GRACE_MS = 100

export type WheelZoomOwner = {
  enter: () => void
  leave: () => void
  /** True while the pointer is on this owner, or just left it. */
  owns: () => boolean
  dispose: () => void
}

const owners = new Set<WheelZoomOwner>()

export function createWheelZoomOwner(): WheelZoomOwner {
  let hovered = false
  let leftAt = Number.NEGATIVE_INFINITY
  const owner: WheelZoomOwner = {
    enter: () => {
      hovered = true
    },
    leave: () => {
      if (hovered) {
        hovered = false
        leftAt = performance.now()
      }
    },
    owns: () => hovered || performance.now() - leftAt < LEAVE_GRACE_MS,
    dispose: () => {
      owners.delete(owner)
    }
  }
  owners.add(owner)
  return owner
}

export function isPointerOnWheelZoomOwner(): boolean {
  for (const owner of owners) {
    if (owner.owns()) {
      return true
    }
  }
  return false
}
