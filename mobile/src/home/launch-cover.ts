import {
  keepLaunchPicture,
  launchCoverIsPicture,
  liftLaunchCover
} from '../../modules/orca-mobile-web-shell/src/spare-document'

// Rows are usually in well before this, even over a relay; past it the user sees what there is.
const FILL_DEADLINE_MS = 3_000

let settleFilled: () => void = () => {}
const filled = new Promise<void>((resolve) => {
  settleFilled = resolve
})

type Tap = { readonly x: number; readonly y: number }
let tap: Tap | null = null
const listeners = new Set<() => void>()

export function homeFilled(): void {
  settleFilled()
}

/** A tap made on the picture of Home, for the page that has taken its place. */
export function readLaunchTap(): Tap | null {
  return tap
}

export function onLaunchTap(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Home has drawn. A picture of it waits for the rows, so it never gives way to grey stand-ins. */
export async function revealHome(homeInView: () => boolean): Promise<void> {
  if (launchCoverIsPicture()) {
    await Promise.race([
      filled,
      new Promise<void>((resolve) => setTimeout(resolve, FILL_DEADLINE_MS))
    ])
  }
  const tapped = await liftLaunchCover()
  // A notification's chat may have opened over Home; the tap was meant for Home.
  if (tapped !== null && homeInView()) {
    tap = tapped
    listeners.forEach((listener) => listener())
  }
}

export { keepLaunchPicture }
