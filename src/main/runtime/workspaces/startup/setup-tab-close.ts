export type SetupTabLocation = { worktreeId: string; tabId: string; leafId: string }

export type SetupTabCloseHost = {
  locate: (ptyId: string) => SetupTabLocation | null
  /** The tab holds only this pane. */
  isSinglePane: (location: SetupTabLocation) => boolean
  isPinned: (location: SetupTabLocation) => boolean
  /** Tabs of any kind the workspace shows besides this one: terminals, chats, editors, browsers. */
  countOtherTabs: (location: SetupTabLocation) => number
  /** Closes without recording the tab for reopen and without moving the user's selection. */
  close: (location: SetupTabLocation) => Promise<void>
}

/** Closes a finished Setup tab only when it is single-pane, unpinned and not the workspace's last tab. */
export async function closeFinishedSetupTab(
  host: SetupTabCloseHost,
  ptyId: string
): Promise<'closed' | 'kept'> {
  const location = host.locate(ptyId)
  if (
    !location ||
    !host.isSinglePane(location) ||
    host.isPinned(location) ||
    host.countOtherTabs(location) < 1
  ) {
    return 'kept'
  }
  await host.close(location)
  return 'closed'
}
