import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useMemo } from 'react'
import { readBots, useBots } from '@/lib/bot-catalog'
import { selectBotsListed } from '@/components/sidebar/sidebar-section-visibility'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { getBotHiddenWorktreeIdentities, getBotHomes } from '../../../../shared/bots/bot-homes'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { selectBotStoreInstallationId, selectStampedBotWorktrees } from './use-bot-worker-statuses'

const NONE: ReadonlySet<string> = new Set()
const NO_CHILDREN: ReadonlyMap<string, readonly Worktree[]> = new Map()
const EMPTY_ROWS: readonly Worktree[] = []

function hiddenIdentities(
  botHomes: ReturnType<typeof getBotHomes<Bot, FolderWorkspace>>,
  childrenByParent: ReadonlyMap<string, readonly Worktree[]>,
  rows: readonly Worktree[],
  installationIds: readonly string[]
): ReadonlySet<string> {
  if (botHomes.length === 0) {
    return NONE
  }
  return getBotHiddenWorktreeIdentities(
    botHomes.map(({ home }) => home),
    childrenByParent,
    {
      rows,
      owners: botHomes.map(({ bot }, index) => ({
        botId: bot.id,
        hostId: bot.hostId,
        installationId: installationIds[index] || undefined
      }))
    }
  )
}

/** Host identities hidden from Projects while Hide bot workspaces is on (bot-listed and top-level creates). */
export function readBotHiddenWorktreeIdentities(
  state: AppState,
  statuses: RuntimeStatuses
): ReadonlySet<string> {
  const bots = state.hideBotCreatedWorkspaces && selectBotsListed(state) ? readBots() : []
  if (!bots.length) {
    return NONE
  }
  const homes = getBotHomes(bots, selectFolderWorkspaces(state))
  return hiddenIdentities(
    homes,
    selectSidebarChildrenByParentIdentity(state, statuses),
    selectStampedBotWorktrees(state),
    homes.map(({ bot }) => selectBotStoreInstallationId(state, statuses, bot.hostId) ?? '')
  )
}

/** Host identities hidden from Projects while Hide bot workspaces is on (bot-listed and top-level creates). */
export function useBotHiddenWorktreeIdentities(): ReadonlySet<string> {
  const hideBotCreated = useAppStoreKey('hideBotCreatedWorkspaces')
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsListed)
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
  return useMemo(
    () => hiddenIdentities(botHomes, childrenByParent, stampedRows, installationKey.split('\n')),
    [botHomes, stampedRows, childrenByParent, installationKey]
  )
}
