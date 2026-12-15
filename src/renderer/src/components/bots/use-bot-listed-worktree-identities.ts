import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useMemo } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { getBotHomes, getBotListedWorktreeIdentities } from '../../../../shared/bots/bot-homes'
import type { Worktree } from '../../../../shared/worktree/types'
import { selectBotStoreInstallationId, selectStampedBotWorktrees } from './use-bot-worker-statuses'

const NONE: ReadonlySet<string> = new Set()
const NO_CHILDREN: ReadonlyMap<string, readonly Worktree[]> = new Map()
const EMPTY_ROWS: readonly Worktree[] = []

/** The worktrees to leave out of their project list while Hide bot workspaces is on and the Bots section shows them. */
export function useBotListedWorktreeIdentities(): ReadonlySet<string> {
  const hideBotCreated = useAppStoreKey('hideBotCreatedWorkspaces')
  const botsEnabled = useBotsEnabled()
  const bots = useBots(hideBotCreated && botsEnabled)
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const stampedRows = useAppStore((s) =>
    bots.length === 0 ? EMPTY_ROWS : selectStampedBotWorktrees(s)
  )
  // With no bot to list, Projects skip the sidebar-wide children projection.
  const childrenByParent = useAppStoreWithHostStatuses((s, statuses) =>
    bots.length === 0 ? NO_CHILDREN : selectSidebarChildrenByParentIdentity(s, statuses)
  )
  const botHomes = useMemo(() => getBotHomes(bots, folderWorkspaces), [bots, folderWorkspaces])
  const installationKey = useAppStoreWithHostStatuses((s, statuses) =>
    botHomes
      .map(({ bot }) => selectBotStoreInstallationId(s, statuses, bot.hostId) ?? '')
      .join('\n')
  )
  return useMemo(() => {
    if (botHomes.length === 0) {
      return NONE
    }
    const installationIds = installationKey.split('\n')
    return getBotListedWorktreeIdentities(
      botHomes.map(({ home }) => home),
      childrenByParent,
      {
        rows: stampedRows,
        owners: botHomes.map(({ bot }, index) => ({
          botId: bot.id,
          hostId: bot.hostId,
          installationId: installationIds[index] || undefined
        }))
      }
    )
  }, [botHomes, stampedRows, childrenByParent, installationKey])
}
