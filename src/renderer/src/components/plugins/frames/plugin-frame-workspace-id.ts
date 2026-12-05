import { createContext, useContext } from 'react'

/**
 * The workspace a plugin frame is told it belongs to. Set around a panel drawn in a workspace tab
 * whose manifest scopes it to that workspace; null everywhere else (the sidebar, a global panel,
 * a custom editor), where a frame is told nothing.
 */
export const PluginFrameWorkspaceIdContext = createContext<string | null>(null)

export function usePluginFrameWorkspaceId(): string | null {
  return useContext(PluginFrameWorkspaceIdContext)
}
