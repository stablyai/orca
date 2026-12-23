import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { subscribeToBotCatalog, useBots, useBotsEnabled } from '@/lib/bot-catalog'
import {
  readBotHostIds,
  readBotHostListed,
  readBotHostListFailed
} from '@/lib/bot-catalog-snapshot'
import { useBotGroups } from '@/lib/bot-group-list'
import { isHome } from '../../../../shared/bots/bot-homes'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

const readAnsweredBotHosts = (): string =>
  readBotHostIds()
    .filter((id) => readBotHostListed(id) || readBotHostListFailed(id))
    .join('\n')
const subscribeToNothing = (): (() => void) => () => {}
const readNone = (): string => ''

/** Tells the folder a bot, or a group of them, chats in from an ordinary workspace. */
export function useQuiboBotHomes(): (workspace: FolderWorkspace) => boolean {
  const enabled = useBotsEnabled()
  const bots = useBots(enabled)
  const groups = useBotGroups(enabled)
  const answeredHosts = useSyncExternalStore(
    enabled ? subscribeToBotCatalog : subscribeToNothing,
    enabled ? readAnsweredBotHosts : readNone
  )
  const answered = useMemo(() => new Set(answeredHosts.split('\n')), [answeredHosts])
  const owners = useMemo(() => [...bots, ...groups], [bots, groups])
  return useCallback(
    (workspace) =>
      isHome(workspace, owners) ||
      // Until its computer has listed its bots, only the path tells a bot's home.
      (!answered.has(getRepoExecutionHostId(workspace)) &&
        /[\\/]\.orca[\\/]bots[\\/]/.test(workspace.folderPath)),
    [answered, owners]
  )
}
