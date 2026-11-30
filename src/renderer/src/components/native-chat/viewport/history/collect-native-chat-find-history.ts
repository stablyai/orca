import type {
  NativeChatFindHistoryRequest,
  NativeChatOlderPageResult
} from './native-chat-pagination'

const MAX_PAGES = 1000

/** Keep contiguous pages private until one publication can expose the target and its whole suffix. */
export async function collectNativeChatFindHistory<Cursor, Page>({
  find,
  initial,
  read,
  advance,
  contains,
  superseded
}: {
  find: NativeChatFindHistoryRequest
  initial: Cursor
  read: (cursor: Cursor) => Promise<Page | null>
  advance: (page: Page, cursor: Cursor) => Cursor | null
  contains: (page: Page, entryId: string) => boolean
  superseded: () => boolean
}): Promise<{ pages: Page[]; result: NativeChatOlderPageResult }> {
  const pages: Page[] = []
  const cancel = (): void => {
    pages.length = 0
  }
  find.signal.addEventListener('abort', cancel, { once: true })
  try {
    let cursor = initial
    const visited = new Set<Cursor>([initial])
    for (let count = 0; count < MAX_PAGES; count++) {
      if (find.signal.aborted || superseded()) {
        return { pages: [], result: 'superseded' }
      }
      const page = await read(cursor).catch(() => null)
      if (find.signal.aborted || superseded()) {
        return { pages: [], result: 'superseded' }
      }
      if (!page) {
        return { pages, result: 'failed' }
      }
      pages.push(page)
      if (contains(page, find.entryId)) {
        return { pages, result: 'applied' }
      }
      const next = advance(page, cursor)
      if (next === null || visited.has(next)) {
        return { pages, result: 'exhausted' }
      }
      visited.add(next)
      cursor = next
    }
    return { pages, result: 'failed' }
  } finally {
    find.signal.removeEventListener('abort', cancel)
  }
}
