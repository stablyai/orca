import { useMemo } from 'react'
import { useWorkspaceAgents } from '@/components/bots/bot-workspace'
import { useAppStoreEntry, useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { botExplorerKeys, resolveBotExplorer } from '@/store/slices/right-sidebar/bot-explorer'

export function useBotExplorer(mode: 'picker' | 'watch' = 'picker') {
  const home = useAppStoreKey('activeWorktreeId')
  const choice = useAppStoreEntry('botExplorerByWorkspace', home)
  const bots = useWorkspaceAgents(mode === 'watch' && !choice ? null : home)
  const state = useAppStoreFieldsWhen(bots.length > 0, botExplorerKeys, (s) => s, null)
  return useMemo(() => state && resolveBotExplorer(state, bots, choice), [state, bots, choice])
}
