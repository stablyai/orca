import { selectBotsListed } from '@/components/sidebar/sidebar-section-visibility'
import { useBots } from '@/lib/bot-catalog'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'

/** Whether Hide bot workspaces has anything to do, so menus can leave out its row and heading. */
export function useHideBotFilterOffered(): boolean {
  const hide = useAppStoreKey('hideBotCreatedWorkspaces')
  // With the Bots section hidden the filter has nothing to move.
  const botsListed = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsListed)
  const hasBots = useBots(botsListed).length > 0
  // Kept while off so the change stays reachable to undo.
  return botsListed && (hasBots || !hide)
}
