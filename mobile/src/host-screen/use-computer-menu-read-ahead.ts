import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { MCP_SERVERS_RUNTIME_CAPABILITY } from '#shared/mcp-servers/mcp-servers'
import { MENU_SCREENS, readScreenAhead } from '../query/screen-read-ahead'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'

/** Reads what the menu's screens open on while the menu is up, so the one picked is here or on its way. */
export function useComputerMenuReadAhead(
  hostId: string,
  client: RpcClient | null,
  open: boolean
): void {
  const queryClient = useQueryClient()
  const servesMcp = useRouteCapability(MCP_SERVERS_RUNTIME_CAPABILITY)
  useEffect(() => {
    if (!open || !client) {
      return
    }
    for (const screen of MENU_SCREENS) {
      if (screen !== 'mcp' || servesMcp) {
        readScreenAhead(screen, queryClient, { hostId, client })
      }
    }
  }, [client, hostId, open, queryClient, servesMcp])
}
