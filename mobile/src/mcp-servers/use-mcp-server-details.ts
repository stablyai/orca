import { useEffect, useRef, useState } from 'react'
import { botToolSignInUnreadable } from '../../../src/shared/bot-tool-sign-in'
import type { BotToolDetails } from '../../../src/shared/bot-tools'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { mcpServerDetailsRead, type PhoneMcpServer } from './mcp-server-operations'

/** The saved command or address, read when needed and retried when connection returns; null until read. */
export function useMcpServerDetails(
  client: RpcClient | null,
  server: PhoneMcpServer,
  online: boolean,
  revision: number
): BotToolDetails | null {
  const [loaded, setLoaded] = useState<{ key: string; details: BotToolDetails } | null>(null)
  const readsDetails =
    server.signIn === undefined ||
    server.keyMissing === true ||
    botToolSignInUnreadable(server.signIn)
  const key = `${server.id}\0${server.detail}\0${revision}`
  const succeeded = useRef<{ client: RpcClient; key: string } | null>(null)
  useEffect(() => {
    if (
      !client ||
      !online ||
      !readsDetails ||
      (succeeded.current?.client === client && succeeded.current.key === key)
    ) {
      return undefined
    }
    // Why: an earlier read may be out of date by the time its key comes back.
    succeeded.current = null
    let live = true
    void mcpServerDetailsRead
      .request(client, { id: server.id })
      .then((reply) => {
        if (live) {
          const details = mcpServerDetailsRead.interpret(reply)
          succeeded.current = { client, key }
          setLoaded({ key, details })
        }
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [client, key, online, readsDetails, server.id])
  return readsDetails && loaded?.key === key ? loaded.details : null
}
