import { useCallback, useEffect, useRef } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { browserHomePageRead } from './mobile-session-browser-operations'

// How long a read may take, and how long it serves: the profile picker closes and reopens the sheet.
const HOME_PAGE_READ_MS = 5_000

async function readBrowserHomePage(client: RpcClient): Promise<string | null> {
  try {
    const reply = browserHomePageRead.interpret(
      await browserHomePageRead.request(client, null, {
        timeoutMs: HOME_PAGE_READ_MS,
        budgetSpansConnect: true
      })
    )
    return reply.accepted ? reply.value : null
  } catch {
    return null
  }
}

/**
 * Reads the desktop's default browser page as the new-tab sheet opens. The returned function waits for that read, so a
 * tap that beats a slow network still gets the page; null opens a blank tab.
 */
export function useMobileBrowserHomePage(
  client: RpcClient | null,
  sheetOpen: boolean
): () => Promise<string | null> {
  const lastRead = useRef<{
    client: RpcClient
    at: number
    url: Promise<string | null>
  } | null>(null)
  useEffect(() => {
    if (!client || !sheetOpen) {
      return
    }
    const last = lastRead.current
    if (last?.client !== client || Date.now() - last.at >= HOME_PAGE_READ_MS) {
      lastRead.current = { client, at: Date.now(), url: readBrowserHomePage(client) }
    }
  }, [client, sheetOpen])
  return useCallback(async () => lastRead.current?.url ?? null, [])
}
