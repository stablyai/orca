import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useMemo } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectLineageStoreInstallationId,
  selectSidebarChildrenByParentIdentity
} from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { getBotHomes, getBotListedWorktreeIdentities } from '../../../../shared/bots/bot-homes'
import { getFolderWorkspaceWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { lineageStoreKeyOfRow } from '../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import type { Worktree } from '../../../../shared/worktree/types'

const NONE: ReadonlySet<string> = new Set()
const NO_CHILDREN: ReadonlyMap<string, readonly Worktree[]> = new Map()
const EMPTY_WORKTREES: Record<string, Worktree[]> = {}

/** The worktrees to leave out of their project list while Hide bot workspaces is on and the Bots section shows them. */
export function useBotListedWorktreeIdentities(): ReadonlySet<string> {
  const hideBotCreated = useAppStore((s) => s.hideBotCreatedWorkspaces)
  const botsEnabled = useBotsEnabled()
  const bots = useBots(hideBotCreated && botsEnabled)
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const worktreesByRepo = useAppStore((s) =>
    bots.length === 0 ? EMPTY_WORKTREES : selectWorktreesByRepo(s)
  )
  // With no bot to list, Projects skip the sidebar-wide children projection.
  const childrenByParent = useAppStoreWithHostStatuses((s, statuses) =>
    bots.length === 0 ? NO_CHILDREN : selectSidebarChildrenByParentIdentity(s, statuses)
  )
  const installationKey = useAppStoreWithHostStatuses((s, statuses) =>
    bots
      .map((bot) => {
        const key = lineageStoreKeyOfRow({ id: '', hostId: bot.hostId })
        return key !== undefined ? (selectLineageStoreInstallationId(s, statuses, key) ?? '') : ''
      })
      .join('\n')
  )
  return useMemo(() => {
    if (bots.length === 0) {
      return NONE
    }
    const installationIds = installationKey.split('\n')
    return getBotListedWorktreeIdentities(
      getBotHomes(bots, folderWorkspaces).map(({ home }) => home),
      childrenByParent,
      {
        rows: [
          ...getIndexedAllWorktrees(worktreesByRepo),
          ...folderWorkspaces.map((folder) => getFolderWorkspaceWorktree(folder))
        ],
        owners: bots.map((bot, index) => ({
          botId: bot.id,
          hostId: bot.hostId,
          installationId: installationIds[index] || undefined
        }))
      }
    )
  }, [bots, folderWorkspaces, worktreesByRepo, childrenByParent, installationKey])
}
