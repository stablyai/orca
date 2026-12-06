import { useMemo } from 'react'
import { useBotHomeWorkspaces, useBots } from '@/lib/bot-catalog'
import {
  useCurrentWindowBotClaim,
  useCurrentWindowBotClaims
} from '@/lib/workspace/ownership/window-ownership-client'
import type { Bot } from '../../../../shared/bot-types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

const NO_GROUPS: readonly never[] = []

export type CurrentWindowBotEntry = {
  readonly claim: BotWindowClaim
  readonly bot: Bot | null
  readonly home: FolderWorkspace | null
}

/** Resolves the bot claimed by a bot window on its exact execution host. */
export function findBotForWindowClaim(
  bots: readonly Bot[],
  claim: BotWindowClaim | null
): Bot | null {
  if (!claim) {
    return null
  }
  return (
    bots.find((entry) => entry.id === claim.botId && entry.hostId === claim.hostId) ??
    bots.find(
      (entry) =>
        entry.hostId === claim.hostId &&
        folderWorkspaceKey(entry.folderWorkspaceId) === claim.homeWorkspaceKey
    ) ??
    null
  )
}

/** Resolves a bot's home folder workspace strictly on the bot's own execution host. */
export function findBotHomeForHost(
  homes: readonly FolderWorkspace[],
  bot: Bot | null
): FolderWorkspace | null {
  if (!bot) {
    return null
  }
  return (
    homes.find(
      (folder) =>
        folder.id === bot.folderWorkspaceId && getRepoExecutionHostId(folder) === bot.hostId
    ) ?? null
  )
}

/** Current bot window's primary claim, resolved bot, and host-matched home folder workspace. */
export function useCurrentWindowBot(enabled = true): {
  claim: BotWindowClaim | null
  bot: Bot | null
  home: FolderWorkspace | null
} {
  const claim = useCurrentWindowBotClaim()
  const bots = useBots(enabled)
  const homes = useBotHomeWorkspaces(enabled ? bots : NO_GROUPS, NO_GROUPS)
  const bot = useMemo(() => findBotForWindowClaim(bots, claim), [bots, claim])
  const home = useMemo(() => findBotHomeForHost(homes, bot), [homes, bot])
  return { claim, bot, home }
}

/** Every bot claimed by the current bot window, in claim order. */
export function useCurrentWindowBots(enabled = true): readonly CurrentWindowBotEntry[] {
  const claims = useCurrentWindowBotClaims()
  const bots = useBots(enabled)
  const homes = useBotHomeWorkspaces(enabled ? bots : NO_GROUPS, NO_GROUPS)
  return useMemo(
    () =>
      claims.map((claim) => {
        const bot = findBotForWindowClaim(bots, claim)
        const home = findBotHomeForHost(homes, bot)
        return { claim, bot, home }
      }),
    [claims, bots, homes]
  )
}
