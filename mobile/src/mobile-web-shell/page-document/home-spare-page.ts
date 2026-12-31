import {
  claimSpareDocument,
  discardSpareDocument,
  prepareSpareDocument
} from '../../../modules/orca-mobile-web-shell/src/spare-document'
import type { GenerationStore } from '../generations/generation-store'
import { generationDirectoryPath } from '../generations/generation-store-file-system'
import { deriveHostCacheKey } from '../generations/host-cache-key'
import { sharedAppPageFor } from '../app-page/shared-app-page'
import { launchPlaceReopened } from '../../navigation/restore/launch-reopened'
import { mintShellSessionId } from '../session/shell-session-id'

// A Home entry claims the spare about 0.2 s after the tap on a simulator; a native screen keeps it no longer.
const HOME_SPARE_CLAIM_GRACE_MS = 2000

// Hopping between Home and native screens would otherwise boot and destroy a whole page on every return.
const HOME_SPARE_REFILL_BACKOFF_MS = 30_000

// What JS last asked native to park, until a claim or a drop. Native may since have dropped it on
// its own (background, memory); this only saves the claim's native round trip when nothing can match.
let parkedDirectory: string | null = null
let dropTimer: ReturnType<typeof setTimeout> | null = null
// A prepare still reading the store when Home goes must not park a spare after the drop ran.
let homeShown = false
let unclaimedDropAt: number | null = null

function cancelDrop(): void {
  if (dropTimer !== null) {
    clearTimeout(dropTimer)
    dropTimer = null
  }
}

// Boot one page from the first of `hostIds` (most recently connected first) that has a cached build.
export async function prepareHomeSparePage(
  store: GenerationStore,
  hostIds: readonly string[]
): Promise<void> {
  try {
    for (const hostId of hostIds) {
      const active =
        (await sharedAppPageFor(hostId, () => ({ gates: null, screen: null }))) ??
        (await store.readActiveGeneration(deriveHostCacheKey(hostId)))
      if (active === null) {
        continue
      }
      if (!homeShown || homeSpareRefillWaitMs() > 0) {
        return
      }
      const directory = generationDirectoryPath(active.directory)
      const prepared = await prepareSpareDocument(directory, mintShellSessionId())
      if (prepared && !homeShown) {
        await dropUnclaimedHomeSparePage()
      } else if (prepared) {
        parkedDirectory = directory
      }
      return
    }
  } catch {
    // A spare only saves time; the next entry boots its own page without one.
  }
}

// The spare's session id when Home booted it from `directory`; the view mounted with it adopts that page.
export async function claimHomeSparePage(directory: string): Promise<string | null> {
  if (parkedDirectory !== directory) {
    // A launch that reopened this screen shows it before Home, so it gets the page the launch started on.
    return launchPlaceReopened() ? takeAppPage(directory, null) : null
  }
  parkedDirectory = null
  cancelDrop()
  try {
    return await claimSpareDocument(directory)
  } catch {
    return null
  }
}

// How long Home must still wait before booting another spare after one went unclaimed.
export function homeSpareRefillWaitMs(): number {
  if (unclaimedDropAt === null) {
    return 0
  }
  return Math.max(0, unclaimedDropAt + HOME_SPARE_REFILL_BACKOFF_MS - performance.now())
}

// Home is shown; a spare still inside the grace after leaving it stays.
export function enterHomeSparePage(): void {
  homeShown = true
  cancelDrop()
}

// Home lost focus: a page opening from it claims the spare within the grace, anything else drops it.
export function leaveHomeSparePage(): void {
  homeShown = false
  cancelDrop()
  dropTimer = setTimeout(() => {
    dropTimer = null
    void (parkedDirectory === null ? dropHomeSparePage() : dropUnclaimedHomeSparePage())
  }, HOME_SPARE_CLAIM_GRACE_MS)
}

function dropUnclaimedHomeSparePage(): Promise<void> {
  unclaimedDropAt = performance.now()
  return dropHomeSparePage()
}

// Also runs before any host's built files go: that is rare, and a spare must not outlive its files.
export function dropHomeSparePage(): Promise<void> {
  parkedDirectory = null
  return discardSpareDocument().catch(() => undefined)
}

let appPageBoot: { directory: string; prepared: Promise<boolean> } | null = null

/** Starts loading Home's own page before any screen is mounted. The screen adopts it with `takeAppPage`. */
export function bootAppPage(directory: string): void {
  const prepared = prepareSpareDocument(directory, mintShellSessionId(), '/').catch(() => false)
  appPageBoot = { directory, prepared }
}

/**
 * The session id of the page already loading from `directory`, handed out once; null to load a fresh one.
 * `pathname` is the app page asking; a computer's screen is null, and cannot have one already drawing Home.
 */
export async function takeAppPage(
  directory: string,
  pathname: string | null
): Promise<string | null> {
  const boot = appPageBoot
  appPageBoot = null
  if (boot?.directory !== directory || !(await boot.prepared)) {
    return null
  }
  return claimSpareDocument(directory, pathname).catch(() => null)
}
