// Composio's full app catalog for Add a connector, as the desktop's ComposioCatalog reads it: one search at
// a time (a newer query drops an older answer), then more pages on Show more.
import { useCallback, useEffect, useRef, useState } from 'react'
import { composioAppsRead } from '../../session/native-chat/transcript/bot-cards/mobile-composio-operations'
import { readAcrossReconnect } from '../../transport/rpc/read-across-reconnect'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

type ComposioCatalog = {
  apps: { slug: string; name: string }[]
  loading: boolean
  failed: boolean
  more: (() => void) | null
  retry: (() => void) | null
}

// Typing settles this long before the catalog is asked.
const SEARCH_SETTLE_MS = 300

/** Null `search` reads nothing. */
export function useComposioCatalog(
  client: RpcClient | null,
  botId: string,
  search: string | null
): ComposioCatalog {
  const [state, setState] = useState<{
    client: RpcClient | null
    botId: string
    search: string | null
    apps: { slug: string; name: string }[]
    cursor: string | null
    loading: boolean
    failed: boolean
  }>({
    client: null,
    botId: '',
    search: null,
    apps: [],
    cursor: null,
    loading: false,
    failed: false
  })
  const pending = useRef<AbortController | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const read = useCallback(
    (query: string, cursor: string | null) => {
      if (timer.current !== null) {
        clearTimeout(timer.current)
        timer.current = null
      }
      pending.current?.abort()
      if (!client) {
        pending.current = null
        return
      }
      const reading = new AbortController()
      pending.current = reading
      setState((before) => ({
        // Reading the same search again keeps its apps on screen meanwhile.
        ...(before.client === client && before.botId === botId && before.search === query
          ? before
          : { client, botId, search: query, apps: [] }),
        // A failed read is retried from the page it asked for.
        cursor,
        loading: true,
        failed: false
      }))
      void readAcrossReconnect(
        client,
        () =>
          composioAppsRead.request(client, {
            botId,
            ...(query ? { search: query } : {}),
            ...(cursor ? { cursor } : {})
          }),
        reading.signal
      )
        .then((reply) => {
          if (reading.signal.aborted) {
            return
          }
          const page = composioAppsRead.interpret(reply)
          if (pending.current === reading) {
            pending.current = null
          }
          setState((before) => ({
            client,
            botId,
            search: query,
            apps: cursor ? [...before.apps, ...page.apps] : page.apps,
            cursor: page.nextCursor,
            loading: false,
            failed: false
          }))
        })
        .catch(() => {
          if (reading.signal.aborted) {
            return
          }
          if (pending.current === reading) {
            pending.current = null
          }
          setState((before) => ({ ...before, loading: false, failed: true }))
        })
    },
    [client, botId]
  )
  useEffect(() => {
    if (search === null || !client) {
      return
    }
    timer.current = setTimeout(() => {
      timer.current = null
      read(search, null)
    }, SEARCH_SETTLE_MS)
    return () => {
      if (timer.current !== null) {
        clearTimeout(timer.current)
        timer.current = null
      }
      pending.current?.abort()
      pending.current = null
    }
  }, [search, client, read])
  const current =
    search !== null &&
    client !== null &&
    state.client === client &&
    state.botId === botId &&
    state.search === search
  return {
    apps: current ? state.apps : [],
    loading: search !== null && (!current || state.loading),
    failed: current && state.failed,
    more:
      current && state.cursor && !state.loading && !state.failed
        ? () => read(search, state.cursor)
        : null,
    retry: current && state.failed && !state.loading ? () => read(search, state.cursor) : null
  }
}
