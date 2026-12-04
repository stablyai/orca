// Which settings the host runs a Codex check under now, from its MCP list, so a shown check from
// before a change no notice told of (a phone relayed through a desktop) is dropped.
import { useCallback, useState } from 'react'
import { HOST_LIST_TARGET, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { defineHostQuery, useHostQuery } from '../query/host-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { mcpServersListRead, type PhoneMcpServerList } from './mcp-server-operations'

export const mcpServersQuery = defineHostQuery<typeof NO_HOST_LIST_INPUT, PhoneMcpServerList>({
  family: 'mcpServers.list',
  fetch: async (client) =>
    mcpServersListRead.interpret(await mcpServersListRead.request(client, {})),
  staleTime: 0,
  gcTime: 5 * 60_000,
  refetchOnWindowFocus: true,
  signal: { events: ['mcpServersChanged'] }
})

const BASIS_CHECK_EVERY_MS = 60_000

/**
 * The settings a Codex check runs under on the host now, from its list, and when that was read.
 * Read again each minute while `watching` (a check naming its settings is shown), as well as on
 * the list's own notices and focus: a relayed phone may hear no notice of a change.
 */
export function useMcpListCheckBasis(
  hostId: string | undefined,
  client: RpcClient | null,
  watching: boolean
): { basis: string | undefined; at: number } {
  const list = useHostQuery(
    mcpServersQuery,
    { hostId: hostId ?? '', client },
    HOST_LIST_TARGET,
    NO_HOST_LIST_INPUT,
    {
      enabled: watching && hostId !== undefined,
      refetchInterval: watching ? BASIS_CHECK_EVERY_MS : false
    }
  )
  return { basis: list.data?.checkBasis, at: list.dataUpdatedAt }
}

/**
 * A shown check's settings against the host's own, read after it answered: `stale` when they
 * differ, so the caller shows the check no longer (derived as it renders, never a frame late).
 * `answered` records each answer's (none for an older host or Claude Code, never stale this way).
 */
export function useShownCheckBasis(
  hostId: string | undefined,
  client: RpcClient | null
): { answered: (basis: string | undefined) => void; stale: boolean } {
  const [shown, setShown] = useState<{ basis: string; at: number; dropped: boolean } | null>(null)
  // Read the host's settings only while a check that names its own is still shown.
  const listed = useMcpListCheckBasis(hostId, client, shown !== null && !shown.dropped)
  const differs =
    shown !== null &&
    listed.at > shown.at &&
    listed.basis !== undefined &&
    listed.basis !== shown.basis
  if (shown && differs && !shown.dropped) {
    // Kept as it renders (not in an effect, a frame late): it stays hidden, and reads stop.
    setShown({ ...shown, dropped: true })
  }
  const answered = useCallback((basis: string | undefined) => {
    setShown(basis === undefined ? null : { basis, at: Date.now(), dropped: false })
  }, [])
  return { answered, stale: shown !== null && (shown.dropped || differs) }
}
