// Lets the bots' UI, in a layer above, see a host's tab lists around their going into the store.
import type { HostSessionMirrorPatchVerdict } from '../hydration/mirror-settle'

export type TabListFrames = HostSessionMirrorPatchVerdict['frames']
/** Called before the lists are applied, and what it returns after. */
type AppliedTabListsWatch = (frames: TabListFrames) => () => void

let watch: AppliedTabListsWatch | null = null

export function watchAppliedTabLists(next: AppliedTabListsWatch | null): void {
  watch = next
}

export function applyTabListsWatched(frames: TabListFrames, apply: () => void): void {
  const applied = watch?.(frames)
  apply()
  applied?.()
}
