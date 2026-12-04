import { randomUUID } from 'node:crypto'

// No Electron here: the runtime names the tabs it creates, and it also runs without Electron.

/** What, besides the desktop user, may have made a page act since the user last gave it input. */
export type BrowserGuestDrive = {
  /** An agent opened the page, or the page that opened it was the agent's. */
  agentOpened: boolean
  /** A raw CDP proxy client reached the page, or the page that opened it. */
  cdpProxy: boolean
}

// Tabs opened by a driven page or an agent, by the page id they will register under. Never evicted:
// a page whose mark was dropped would register unmarked, so a full table refuses new driven tabs.
export const MAX_EXPECTED_BROWSER_PAGES = 256
const expectedDriveByPageId = new Map<string, BrowserGuestDrive>()

/**
 * Names a tab about to open so its guest starts marked when it registers; returns the page id, or
 * null when too many driven tabs are still opening, and the caller must not open this one.
 */
export function expectBrowserPageDrive(
  drive: BrowserGuestDrive,
  browserPageId: string = randomUUID()
): string | null {
  const current = expectedDriveByPageId.get(browserPageId)
  if (current) {
    expectedDriveByPageId.set(browserPageId, {
      agentOpened: drive.agentOpened || current.agentOpened,
      cdpProxy: drive.cdpProxy || current.cdpProxy
    })
    return browserPageId
  }
  if (expectedDriveByPageId.size >= MAX_EXPECTED_BROWSER_PAGES) {
    return null
  }
  expectedDriveByPageId.set(browserPageId, drive)
  return browserPageId
}

/** Only for a page that can no longer register under this id. */
export function forgetExpectedBrowserPageDrive(browserPageId: string): void {
  expectedDriveByPageId.delete(browserPageId)
}

/** The mark a page id was named with, removed so it applies once. */
export function takeExpectedBrowserPageDrive(browserPageId: string): BrowserGuestDrive | null {
  const drive = expectedDriveByPageId.get(browserPageId) ?? null
  expectedDriveByPageId.delete(browserPageId)
  return drive
}

export function clearExpectedBrowserPageDrives(): void {
  expectedDriveByPageId.clear()
}
