import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useMemo } from 'react'
import { useBots } from '@/lib/bot-catalog'
import { createBotOwnerMatcher, isBotHome } from '../../../../shared/bots/bot-homes'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectFolderAncestorsByIdentity } from '@/store/slices/worktrees/metadata/folder-ancestors-by-identity'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { selectBotStoreInstallationId } from './use-bot-worker-statuses'

export { selectFolderAncestorsByIdentity }

/** Matches a workspace's `botOwner` against listed bots using the sidebar's `createBotOwnerMatcher`. */
export function useBotOwnerMatcher(
  enabled: boolean,
  /** Limits the match to one owner, so a list row does not read every bot on each store write. */
  onlyBotId?: string
): ((row: Pick<Worktree, 'botOwner' | 'hostId'>) => { bot: Bot } | undefined) | undefined {
  const listed = useBots(enabled)
  const bots = useMemo(
    () => (onlyBotId === undefined ? listed : listed.filter((bot) => bot.id === onlyBotId)),
    [listed, onlyBotId]
  )
  const installationKey = useAppStoreWithHostStatusesWhen(
    bots.length > 0,
    (s, statuses) =>
      bots.map((bot) => selectBotStoreInstallationId(s, statuses, bot.hostId) ?? '').join('\n'),
    ''
  )
  return useMemo(() => {
    if (bots.length === 0) {
      return undefined
    }
    const installationIds = installationKey.split('\n')
    return createBotOwnerMatcher(
      bots.map((bot, index) => ({
        bot,
        botId: bot.id,
        hostId: bot.hostId,
        installationId: installationIds[index] || undefined
      }))
    )
  }, [bots, installationKey])
}

type BotWorkerRow = Pick<Worktree, 'id' | 'hostId' | 'botOwner'>

const NO_FOLDERS: readonly FolderWorkspace[] = []

/** A stamped owner can exist without a parent folder. */
export function useWorktreeBot(worktree: BotWorkerRow, enabled: boolean): Bot | null {
  const stamped = Boolean(worktree.botOwner)
  const folders = useAppStoreWithHostStatusesWhen(
    enabled && !stamped,
    (s, statuses) => selectFolderAncestors(s, statuses, worktree),
    NO_FOLDERS
  )
  const matchOwner = useBotOwnerMatcher(
    enabled && stamped && !worktree.botOwner?.released,
    worktree.botOwner?.botId
  )
  const bots = useBots(enabled && folders.length > 0)
  return stamped ? (matchOwner?.(worktree)?.bot ?? null) : botOfFolders(folders, bots)
}

/** The bot owning the nearest of `folders` that is a bot's home. */
export function botOfFolders(
  folders: readonly FolderWorkspace[],
  bots: readonly Bot[]
): Bot | null {
  for (let i = 0; i < folders.length; i += 1) {
    const folder = folders[i]
    for (let j = 0; j < bots.length; j += 1) {
      if (isBotHome(folder, bots[j])) {
        return bots[j]
      }
    }
  }
  return null
}

/** The folder workspaces the sidebar nests this workspace beneath, nearest first. */
export function selectFolderAncestors(
  state: AppState,
  statuses: RuntimeStatuses,
  worktree: BotWorkerRow
): readonly FolderWorkspace[] {
  return (
    selectFolderAncestorsByIdentity(state, statuses).get(getWorktreeHostIdentity(worktree)) ??
    NO_FOLDERS
  )
}
