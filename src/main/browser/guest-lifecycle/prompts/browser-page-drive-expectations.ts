import { randomUUID } from 'node:crypto'

// No Electron here: the runtime names the tabs it creates, and it also runs without Electron.

/** What, besides the desktop user, may have made a page act since the user last gave it input. */
export type BrowserGuestDrive = {
  /** An agent opened the page, or the page that opened it was the agent's. */
  agentOpened: boolean
  /** A raw CDP proxy client reached the page, or the page that opened it. */
  cdpProxy: boolean
}

function addDrive(
  left: BrowserGuestDrive | undefined,
  right: BrowserGuestDrive
): BrowserGuestDrive {
  return {
    agentOpened: left?.agentOpened === true || right.agentOpened,
    cdpProxy: left?.cdpProxy === true || right.cdpProxy
  }
}

// Tabs still opening for a driven page or an agent, by the page id they will register under. Never
// evicted: a page whose mark was dropped would register unmarked, so a full table refuses new
// driven tabs. An id leaves only once its tab exists, or can no longer open under it.
export const MAX_EXPECTED_BROWSER_PAGES = 256
const expectedDriveByPageId = new Map<string, BrowserGuestDrive>()
// The marks of pages that exist, so the next guest a page gets (its webview moved, recreated or
// recovered) starts marked like the last. Dropped when the page closes or the desktop user's own
// input releases it, so this holds at most one entry per open page.
const driveByPageId = new Map<string, BrowserGuestDrive>()

/**
 * Names a tab about to open so its guest starts marked when it registers; returns the page id, or
 * null when too many driven tabs are still opening, and the caller must not open this one.
 */
export function expectBrowserPageDrive(
  drive: BrowserGuestDrive,
  browserPageId: string = randomUUID()
): string | null {
  const page = driveByPageId.get(browserPageId)
  if (page) {
    driveByPageId.set(browserPageId, addDrive(page, drive))
    return browserPageId
  }
  const current = expectedDriveByPageId.get(browserPageId)
  if (!current && expectedDriveByPageId.size >= MAX_EXPECTED_BROWSER_PAGES) {
    return null
  }
  expectedDriveByPageId.set(browserPageId, addDrive(current, drive))
  return browserPageId
}

/** Whether a tab is still opening under this id, its guest to start marked. */
export function isBrowserPageDriveExpected(browserPageId: string): boolean {
  return expectedDriveByPageId.has(browserPageId)
}

/** The tab now exists: its mark lasts as long as the page does, and its opening slot is free. */
export function settleExpectedBrowserPageDrive(browserPageId: string): void {
  const drive = expectedDriveByPageId.get(browserPageId)
  if (drive) {
    expectedDriveByPageId.delete(browserPageId)
    noteBrowserPageDrive(browserPageId, drive)
  }
}

/** Only for an id no tab can open under any more: refused, never sent, or cancelled. */
export function forgetExpectedBrowserPageDrive(browserPageId: string): void {
  expectedDriveByPageId.delete(browserPageId)
}

/** Adds to the mark of a page that exists. */
export function noteBrowserPageDrive(browserPageId: string, drive: BrowserGuestDrive): void {
  if (drive.agentOpened || drive.cdpProxy) {
    driveByPageId.set(browserPageId, addDrive(driveByPageId.get(browserPageId), drive))
  }
}

/** The mark a guest starts with as it registers for this page; the page keeps it for later guests. */
export function takeBrowserPageDrive(browserPageId: string): BrowserGuestDrive | null {
  settleExpectedBrowserPageDrive(browserPageId)
  return driveByPageId.get(browserPageId) ?? null
}

/** The desktop user's own input on the page. */
export function releaseBrowserPageDrive(browserPageId: string): void {
  driveByPageId.delete(browserPageId)
}

/** The page closed, so nothing registers under its id again. */
export function closeBrowserPageDrive(browserPageId: string): void {
  expectedDriveByPageId.delete(browserPageId)
  driveByPageId.delete(browserPageId)
}

export function clearBrowserPageDrives(): void {
  expectedDriveByPageId.clear()
  driveByPageId.clear()
}
