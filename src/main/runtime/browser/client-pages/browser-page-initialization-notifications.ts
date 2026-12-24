import type { ClientPageList } from './runtime-browser-client-page'

/** Collect synchronous admission output, once per list; later real transitions publish immediately. */
export function batchBrowserPageInitializationNotifications<T>(
  notify: (page: ClientPageList) => void,
  admit: (notify: (page: ClientPageList) => void) => T
): T {
  let collecting = true
  const lists = new Map<string, ClientPageList>()
  const changed = (page: ClientPageList): void => {
    if (collecting) {
      lists.set(page.workspaceId, page)
    } else {
      notify(page)
    }
  }
  try {
    return admit(changed)
  } finally {
    collecting = false
    const pending = [...lists.values()]
    lists.clear()
    for (const page of pending) {
      notify(page)
    }
  }
}
