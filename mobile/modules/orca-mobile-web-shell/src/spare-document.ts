import { requireOptionalNativeModule } from 'expo-modules-core'

type SpareDocumentModule = {
  prepareSpareDocument?: (
    directory: string,
    sessionId: string,
    pathname: string | null
  ) => Promise<boolean>
  claimSpareDocument?: (directory: string, pathname: string | null) => Promise<string | null>
  discardSpareDocument?: () => Promise<void>
  rememberLaunchPage?: (note: string | null) => void
  liftLaunchCover?: () => Promise<{ x: number; y: number } | null>
  launchCoverIsPicture?: () => boolean
  keepLaunchPicture?: () => void
}

// A binary built before the spare existed has the module without these functions.
const spareModule = (): SpareDocumentModule | null =>
  requireOptionalNativeModule<SpareDocumentModule>('OrcaMobileWebShell')

const windowModule = () =>
  requireOptionalNativeModule<{ getWindowInfo?: () => { secondary?: boolean } }>('OrcaMultiWindow')

// Launch cover and launch page belong to the main window; a secondary window must not consume or replace them.
function isSecondaryWindow(): boolean {
  try {
    return windowModule()?.getWindowInfo?.().secondary === true
  } catch {
    return false
  }
}

// Boot a page from `directory` under `sessionId` and park it, invisible, until a screen claims it. With a
// `pathname` it also loads that screen's code while it waits.
// False when native declined: a phone under 4 GB, the app not active, a page document shown, or an iOS
// memory warning in the last few minutes.
export async function prepareSpareDocument(
  directory: string,
  sessionId: string,
  pathname: string | null = null
): Promise<boolean> {
  return (await spareModule()?.prepareSpareDocument?.(directory, sessionId, pathname)) ?? false
}

// The parked spare's session id when it was booted from `directory`, handed out once. The view
// mounted under that id adopts the booted page. One already drawing a screen goes only to that `pathname`.
export async function claimSpareDocument(
  directory: string,
  pathname: string | null = null
): Promise<string | null> {
  return (await spareModule()?.claimSpareDocument?.(directory, pathname)) ?? null
}

export async function discardSpareDocument(): Promise<void> {
  await spareModule()?.discardSpareDocument?.()
}

// Lifts the launch cover. Only a picture of Home can return a tap.
export async function liftLaunchCover(): Promise<{ x: number; y: number } | null> {
  if (isSecondaryWindow()) {
    return null
  }
  return (await spareModule()?.liftLaunchCover?.()) ?? null
}

// Whether the cover shows Home as it was last left, rather than the logo.
export function launchCoverIsPicture(): boolean {
  if (isSecondaryWindow()) {
    return false
  }
  return spareModule()?.launchCoverIsPicture?.() ?? false
}

// Takes a picture of the window for the next launch; a note with `picture` uses it.
export function keepLaunchPicture(): void {
  if (isSecondaryWindow()) {
    return
  }
  spareModule()?.keepLaunchPicture?.()
}

type LaunchPageNote = {
  readonly directory: string
  /** The app's answer to the page, under a session id of its own, so the page can draw before this code runs. */
  readonly init?: unknown
  /** When the route's params in `init` stop being where the user left off, in ms since 1970. */
  readonly tabUntil?: number
  /** The last picture taken is of just what this launch opens. */
  readonly picture?: boolean
}

// The page native starts at the next launch, before this code runs; null for none. Used up by that launch,
// so name it again once it has drawn.
export function rememberLaunchPage(note: LaunchPageNote | null): void {
  if (isSecondaryWindow()) {
    return
  }
  spareModule()?.rememberLaunchPage?.(note === null ? null : JSON.stringify(note))
}
