import { useMemo } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { defineHostQuery, useHostQuery } from '../query/host-query'
import { settingsSignal } from '../query/settings-query-signal'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isMcpMethodNotYet, mcpBotsEnabledRead } from './mcp-server-operations'

const botsEnabledQuery = defineHostQuery({
  family: 'mcpServers.botsEnabled',
  fetch: async (client) => {
    try {
      return mcpBotsEnabledRead.interpret(await mcpBotsEnabledRead.request(client)).botsEnabled
    } catch (error) {
      if (isMcpMethodNotYet(error)) {
        return false
      }
      throw error
    }
  },
  staleTime: 60_000,
  gcTime: 5 * 60_000,
  refetchOnWindowFocus: true,
  signal: settingsSignal(['botsEnabled'])
})

/** Whether bots are enabled on this MCP screen's host; false while unread or unsupported. */
export function useMcpHostBotsEnabled(
  hostId: string,
  client: RpcClient | null,
  enabled: boolean,
  executionHost?: ExecutionHostId
): boolean {
  const exec = executionHost ?? LOCAL_EXECUTION_HOST_ID
  const target = useMemo(() => ({ exec }), [exec])
  const query = useHostQuery(botsEnabledQuery, { hostId, client }, target, NO_HOST_LIST_INPUT, {
    enabled
  })
  return enabled && query.data === true
}
