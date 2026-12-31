import type { QueryClient } from '@tanstack/react-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

/** A computer's screens that open from its menu, as their routes name them. */
export const MENU_SCREENS = ['tasks', 'automations', 'accounts', 'mcp'] as const
type MenuScreen = (typeof MENU_SCREENS)[number]

type ReadAhead = (
  queryClient: QueryClient,
  host: { hostId: string; client: RpcClient }
) => Promise<void>

const reads: Partial<Record<MenuScreen, ReadAhead>> = {}

/** What a screen opens on, said by its own code as that loads: the menu's page then carries none of it. */
export function setScreenReadAhead(screen: MenuScreen, read: ReadAhead): void {
  reads[screen] = read
}

/** Plain reads: none notes a person's open, so none starts a stopped WSL distro. */
export function readScreenAhead(
  screen: MenuScreen,
  queryClient: QueryClient,
  host: { hostId: string; client: RpcClient }
): void {
  // The opened screen reads again and says what failed.
  reads[screen]?.(queryClient, host).catch(() => {})
}
