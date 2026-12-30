const PREFIX = 'kept-unsent:'

/** Where a draft waits, saved like a tab's, while no tab shows its terminal or conversation. */
export const keptUnsentTabId = (key: string): string => `${PREFIX}${key}`

export const isKeptUnsentTabId = (tabId: string): boolean => tabId.startsWith(PREFIX)
