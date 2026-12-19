// Regions that zoom themselves on Ctrl+wheel (e.g. chat visuals). Electron still emits `zoom-changed`
// for that gesture and main forwards it as an app zoom command tagged `wheel`; while the pointer is on an
// owner, that command is dropped before fan-out, so no app surface (UI, chat, editor, terminal) zooms too.
// Pointer enter/leave on the owner's host element cannot be forged by content inside it.

// Main's command can land just after the pointer left; a short grace keeps it from zooming the app while
// limiting how long a fresh gesture elsewhere can be mistaken for the owner's.
const LEAVE_GRACE_MS = 100

export type WheelZoomOwner = {
  enter: () => void
  leave: () => void
  /** True only while the pointer is on this owner. */
  hovered: () => boolean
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
    hovered: () => hovered,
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
