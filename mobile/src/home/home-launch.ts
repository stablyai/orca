import { keepLaunchPicture } from './launch-cover'
import { rememberLaunchPage } from '../../modules/orca-mobile-web-shell/src/spare-document'
import {
  installNewestAppPage,
  openRecordedAppPage,
  type AppPageGeneration,
  type AppPageSource
} from '../mobile-web-shell/app-page/app-page-generation'
import {
  decodeAppPageRecord,
  NO_APP_PAGE,
  recordDrawn,
  recordAsked,
  recordForLaunch,
  recordInstalled,
  recordNotAsked,
  saveAppPageRecord,
  withoutBuild,
  withoutSlot,
  type AppPageRecord
} from '../mobile-web-shell/app-page/app-page-record'
import { decideSharedAppPage, setSharedAppPage } from '../mobile-web-shell/app-page/shared-app-page'
import type { AppPageSlot } from '../mobile-web-shell/app-page/app-page-slot-keys'
import { RESTORE_WITHIN_MS } from '../navigation/restore/launch-place'
import { processGenerationStore } from '../mobile-web-shell/generations/process-generation-store'
import { bootAppPage, dropHomeSparePage } from '../mobile-web-shell/page-document/home-spare-page'

/** Off until pages are signed: a page that draws Home reaches every paired computer. */
export const HOME_PAGE_ENABLED = process.env.EXPO_PUBLIC_ORCA_HOME_PAGE === '1'

// Only a backstop: a page that does not draw is replaced by the app's own Home before this.
const FIRST_FRAME_DEADLINE_MS = 7_000

const SURVIVED_MS = 5_000

let record: AppPageRecord = NO_APP_PAGE
type ShownPage = { readonly page: AppPageGeneration; readonly slot: AppPageSlot }
// The page drawing Home, whose files must not be replaced under it.
let shownPage: ShownPage | null = null
function showPage(next: ShownPage | null): void {
  shownPage = next
  setSharedAppPage(next?.page.active ?? null)
}
// A page is being drawn behind it to take its place, from the slot a newer one would be written to.
let swapping = false
// Home is in view, and its page is counted as asked to draw until it does. A launch from a link shows no Home.
let inView = false
let asked = false
let drawn = false
let resolveLaunch: (page: AppPageGeneration | null) => void = () => {}
const launch = new Promise<AppPageGeneration | null>((resolve) => {
  resolveLaunch = resolve
})
let settleShown: () => void = () => {}
const shown = new Promise<void>((resolve) => {
  settleShown = resolve
})

// What native starts next launch, before any of this runs, and the answer that lets it draw at once.
let launchPage: AppPageGeneration | null = null
let launchInit: {
  readonly buildId: string
  readonly init: unknown
  readonly picture: boolean
} | null = null

function writeLaunchNote(): void {
  rememberLaunchPage(
    launchPage === null
      ? null
      : {
          directory: launchPage.directory,
          // An answer is for the build it was given to; a newer page asks for its own.
          ...(launchInit?.buildId === launchPage.buildId && launchInit.init !== null
            ? {
                init: launchInit.init,
                tabUntil: Date.now() + RESTORE_WITHIN_MS,
                picture: launchInit.picture
              }
            : {})
        }
  )
}

let naming = 0

async function nameLaunchPage(): Promise<void> {
  const read = ++naming
  const page = await openRecordedAppPage(processGenerationStore(), record, '/')
  // A slower read from before a refusal would name the refused page again.
  if (read === naming) {
    launchPage = page
    writeLaunchNote()
  }
}

/**
 * `init` is what the page drawing Home would be told if the app started now; null while Home is covered.
 * `picture`: the screen shows just what such a launch would, so it may stand in for it.
 */
export function keepHomeLaunchInit(buildId: string, init: unknown, picture: boolean): void {
  // Facts can still move after the app is left; the picture is of the moment it was.
  const pictured = launchInit?.picture === true && launchInit.buildId === buildId
  launchInit = { buildId, init, picture: picture && init !== null }
  if (launchInit.picture && !pictured) {
    keepLaunchPicture()
  }
  // Until a page has drawn, native must not be told to start one.
  if (launchPage !== null) {
    writeLaunchNote()
  }
}

function keep(next: AppPageRecord): void {
  record = next
  // A lost write costs one launch's count or one more copy, never a wrong page: the slot names its own build.
  void saveAppPageRecord(next).catch(() => undefined)
}

/**
 * Chooses what draws Home this launch and starts loading it at once, before React has mounted anything. A
 * phone no computer has given a page always gets the app's own Home.
 */
export function startHomeLaunch(stored: Promise<string | null>): void {
  if (!HOME_PAGE_ENABLED) {
    resolveLaunch(null)
    // Native may have started a page an earlier build of the app asked for.
    rememberLaunchPage(null)
    void dropHomeSparePage()
    return
  }
  decideSharedAppPage(launch)
  void (async () => {
    const store = processGenerationStore()
    let next = recordForLaunch(decodeAppPageRecord(await stored))
    let page = await openRecordedAppPage(store, next, '/')
    if (page === null && next.previous !== null) {
      next = withoutSlot(next)
      page = await openRecordedAppPage(store, next, '/')
    }
    keep(page === null ? { ...next, undrawn: 0 } : next)
    if (page === null || next.slot === null) {
      // Native may have started one that this launch decided against.
      void dropHomeSparePage()
    } else {
      showPage({ page, slot: next.slot })
      bootAppPage(page.directory)
      // A launch from a link never draws Home, but by now it has proved the page does not end the app.
      setTimeout(() => void nameLaunchPage(), SURVIVED_MS)
    }
    return page
  })().then(resolveLaunch, () => resolveLaunch(null))
}

export function homeLaunchPage(): Promise<AppPageGeneration | null> {
  return launch
}

/** A page drew Home: it is good to open again, and the splash may go. */
export function homePageDrawn(buildId: string): void {
  drawn = true
  const shownNow = shownPage?.page.buildId === buildId ? { slot: shownPage.slot, buildId } : null
  if (record.buildId === buildId ? record.undrawn > 0 || !record.drawn : shownNow !== null) {
    keep(recordDrawn(record, shownNow))
  }
  void nameLaunchPage()
  settleShown()
}

/** A page could not draw Home here. The next launch opens the one before it, and never this one again. */
export function homePageRefused(buildId: string): void {
  keep(withoutBuild(record, buildId))
  if (shownPage?.page.buildId === buildId) {
    showPage(null)
  }
  void nameLaunchPage()
  settleShown()
}

/**
 * Whether Home is in view with its page still to draw. A page under another screen (a notification's chat,
 * a reopened session) cannot paint, so such a launch says nothing about it and holds no splash.
 */
export function askHomePageToDraw(next: boolean): void {
  inView = next
  void launch.then(() => {
    // A newer page may have been put in place since; it was not asked.
    const isShown = shownPage !== null && shownPage.page.buildId === record.buildId
    if (inView !== asked && !drawn && isShown) {
      asked = inView
      keep(asked ? recordAsked(record) : recordNotAsked(record))
    }
  })
  if (!next) {
    settleShown()
  }
}

/** A page took too long this once. The app's own Home shows now, and the launch count decides about the page. */
export function homePageStalled(): void {
  // Leaving the app now must not take back that it was asked and did not draw.
  drawn = true
  // The app's own Home may go to another tab, which the answer kept for this page does not know.
  launchInit = null
  if (launchPage !== null) {
    writeLaunchNote()
  }
  showPage(null)
  settleShown()
}

export function homeInView(): boolean {
  return inView
}

/** Holds the splash until Home has drawn, so a page never flashes in over an empty screen. */
export async function homeReady(): Promise<void> {
  if ((await launch) !== null && inView) {
    await Promise.race([
      shown,
      new Promise<void>((resolve) => setTimeout(resolve, FIRST_FRAME_DEADLINE_MS))
    ])
  }
}

let installing: Promise<unknown> = Promise.resolve()

/**
 * Puts the newest page among these computers in place to be opened later, one look at a time. Answers with
 * the computers that need not be asked again; null when now is not the time.
 */
export function prepareNextHomePage<Source extends AppPageSource>(
  read: () => readonly Source[],
  signal: AbortSignal
): Promise<readonly Source[] | null> {
  const look = async (): Promise<readonly Source[] | null> => {
    // Until this launch has chosen, the record and the slot in use are not known.
    await launch
    if (signal.aborted || swapping) {
      return null
    }
    // Read only now: the look before this one may have asked some of them.
    const sources = read()
    if (sources.length === 0) {
      return []
    }
    try {
      const { installed, answered } = await installNewestAppPage(
        processGenerationStore(),
        record,
        shownPage?.slot ?? null,
        sources,
        '/',
        signal
      )
      if (installed !== null) {
        keep(recordInstalled(record, installed))
        await nameLaunchPage()
      }
      return sources.filter((source) => answered.includes(source))
    } catch (error) {
      if (!signal.aborted) {
        console.warn('[home] could not put a new page in place', error)
      }
      return null
    }
  }
  const looked = installing.then(look)
  installing = looked
  return looked
}

/** The page waiting to replace the one drawing Home, to be drawn behind it; null when there is none. */
export async function beginHomePageSwap(): Promise<AppPageGeneration | null> {
  if (swapping || shownPage === null || record.slot === shownPage.slot) {
    return null
  }
  swapping = true
  await installing
  const started = record
  const next = recordForLaunch(started)
  const page =
    next.slot === null || next.slot === shownPage?.slot
      ? null
      : await openRecordedAppPage(processGenerationStore(), next, '/')
  // The page in view failed or was asked again meanwhile, and the record says so; the next return tries again.
  if (record !== started) {
    swapping = false
    return null
  }
  if (page === null) {
    if (next !== started) {
      // It was given up on, so a newer one may be put in its place.
      keep(next)
      void nameLaunchPage()
    }
    swapping = false
    return null
  }
  keep(recordAsked(next))
  return page
}

/** Home went away with the swap unfinished, which says nothing about the page that was drawing. */
export function cancelHomePageSwap(): void {
  keep(recordNotAsked(record))
  endHomePageSwap(null)
}

/** The swap is over: `page` draws Home now, or null when the one before it stayed. */
export function endHomePageSwap(page: AppPageGeneration | null): void {
  swapping = false
  if (page !== null && record.slot !== null) {
    showPage({ page, slot: record.slot })
  }
}
