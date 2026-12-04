import { randomUUID } from 'node:crypto'

// No Electron here: the runtime names the tabs it creates, and it also runs without Electron.

/** What, besides the desktop user, may have made a page act since the user last gave it input. */
export type BrowserGuestDrive = {
  /** An agent opened the page, or the page that opened it was the agent's. */
  agentOpened: boolean
  /** A raw CDP proxy client reached the page, or the page that opened it. */
  cdpProxy: boolean
}

// Tabs opened by a driven page or an agent, by the page id they will register under.
const MAX_EXPECTED_PAGES = 256
const expectedDriveByPageId = new Map<string, BrowserGuestDrive>()

/** Names a tab about to open so its guest starts marked when it registers; returns the page id. */
export function expectBrowserPageDrive(
  drive: BrowserGuestDrive,
  browserPageId: string = randomUUID()
): string {
  if (expectedDriveByPageId.size >= MAX_EXPECTED_PAGES) {
    const oldest = expectedDriveByPageId.keys().next().value
    if (oldest !== undefined) {
      expectedDriveByPageId.delete(oldest)
    }
  }
  expectedDriveByPageId.set(browserPageId, drive)
  return browserPageId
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
