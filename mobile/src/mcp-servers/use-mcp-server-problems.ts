import { useEffect, useRef, useState } from 'react'
import { newMcpProblemsRequestId } from '../../../src/shared/agent-session/view/agent-session-mcp-server-presentation'
import type { BotToolProblem } from '../../../src/shared/bot-tools'
import { subscribeSharedClientEvents } from '../transport/connection/shared-client-events'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useShownCheckBasis } from './mcp-check-basis'
import {
  mcpServerProblemsCancel,
  mcpServerProblemsRead,
  type PhoneMcpServer
} from './mcp-server-operations'

const NO_SHOWN_PROBLEMS: Readonly<Record<string, BotToolProblem>> = {}

/** The CLI's check, which starts the servers, so it runs once the page lists them and stops when it closes. */
export function useMcpServerProblems(
  hostId: string,
  client: RpcClient | null,
  servers: readonly PhoneMcpServer[] | null,
  online: boolean,
  refreshCount: number
): Readonly<Record<string, BotToolProblem>> {
  const [loaded, setLoaded] = useState<{
    signature: string
    problems: Readonly<Record<string, BotToolProblem>>
  }>({ signature: '', problems: NO_SHOWN_PROBLEMS })
  const { answered, stale } = useShownCheckBasis(hostId, client)
  // Checked again when a server comes, goes, or changes connection details (not on switches).
  const signature = servers
    ?.filter((server) => !server.signIn)
    .map((server) => `${server.id}\u0001${server.transport}\u0001${server.detail}`)
    .join('\0')
  const runKey = signature ? `${signature}\u0002${refreshCount}` : ''
  const succeeded = useRef<{ client: RpcClient; runKey: string } | null>(null)
  const [replayed, setReplayed] = useState(0)
  useEffect(() => {
    if (!client || !online || !runKey) {
      succeeded.current = null
      return undefined
    }
    if (succeeded.current?.client === client && succeeded.current.runKey === runKey) {
      return undefined
    }
    let live = true
    // Its own request: letting go of it leaves a tray's or another page's check running.
    const requestId = newMcpProblemsRequestId()
    void mcpServerProblemsRead
      .request(client, { requestId }, { timeoutMs: 120_000 })
      .then((reply) => {
        if (live) {
          const answer = mcpServerProblemsRead.interpret(reply)
          succeeded.current = { client, runKey }
          setLoaded({
            signature: signature ?? '',
            problems: answer.problems
          })
          answered(answer.checkBasis)
        }
      })
      // Leave succeeded unset so reconnecting (online) retries a failed read.
      .catch(() => {})
    // The list or its agents' Arguments changed: the check no longer says how they are now.
    // A reconnect's replayed ready stands for notices missed meanwhile, so it counts as one.
    const stopListening = subscribeSharedClientEvents(client, (event) => {
      const missedNotices = event.type === 'ready' && 'replayed' in event && event.replayed === true
      if ((event.type === 'mcpServersChanged' || missedNotices) && live) {
        live = false
        succeeded.current = null
        setLoaded({ signature: '', problems: {} })
        // Nothing else may end the effect (the same servers), so let go of the check now.
        void mcpServerProblemsCancel.request(client, { requestId }).catch(() => {})
      }
      if (missedNotices) {
        succeeded.current = null
        setReplayed((count) => count + 1)
      }
    })
    return () => {
      live = false
      stopListening()
      void mcpServerProblemsCancel.request(client, { requestId }).catch(() => {})
    }
  }, [client, online, runKey, signature, answered, replayed])
  return stale
    ? NO_SHOWN_PROBLEMS
    : signature && loaded.signature === signature
      ? loaded.problems
      : NO_SHOWN_PROBLEMS
}
