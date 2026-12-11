// Which saved account a session launches on because it works for a bot that keeps its own.
import type { Bot } from '../../shared/bot-types'
import type { BotAccountProvider } from '../../shared/bots/bot-accounts'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { WorkspaceLineage } from '../../shared/worktree/lineage-types'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../shared/workspace/identity/workspace-scope'

/** The saved accounts of this computer a bot may be given. */
export type BotAccountSettings = Partial<
  Pick<GlobalSettings, 'claudeManagedAccounts' | 'codexManagedAccounts'>
> & {
  /** OpenCode's saved accounts live in its own store, not in settings. */
  openCodeAccountIds?: readonly string[]
}

type AccountBot = Pick<Bot, 'id' | 'name' | 'folderWorkspaceId' | 'accounts'>

export type BotSessionAccountSources = {
  bots: () => readonly AccountBot[]
  lineage: () => Readonly<Record<WorkspaceKey, WorkspaceLineage>>
  settings: () => BotAccountSettings
}

/** The bot whose home `workspaceId` is, or whose home that worktree sits under at any depth (its
 *  workers, and the workers those start). */
export function botWorkedForIn<B extends Pick<Bot, 'folderWorkspaceId'>>(
  bots: readonly B[],
  lineage: Readonly<Record<WorkspaceKey, WorkspaceLineage>>,
  workspaceId: string | null | undefined
): B | null {
  if (!workspaceId) {
    return null
  }
  const homes = new Map(bots.map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot]))
  const own = homes.get(workspaceId as WorkspaceKey)
  if (own) {
    return own
  }
  const parents = new Map<string, WorkspaceKey>()
  for (const record of Object.values(lineage)) {
    parents.set(record.childWorkspaceKey, record.parentWorkspaceKey)
  }
  const seen = new Set<string>()
  let key: string | undefined = worktreeWorkspaceKey(workspaceId)
  while (key && !seen.has(key)) {
    seen.add(key)
    const parent = parents.get(key)
    const bot = parent ? homes.get(parent) : undefined
    if (bot) {
      return bot
    }
    key = parent
  }
  return null
}

/** Whether `accountId` is still a saved account a host launch can run on. */
export function botAccountAvailable(
  settings: BotAccountSettings,
  provider: BotAccountProvider,
  accountId: string
): boolean {
  if (provider === 'claude') {
    // A bot's sessions are host children, which cannot use a login kept inside WSL.
    return (settings.claudeManagedAccounts ?? []).some(
      (account) => account.id === accountId && account.managedAuthRuntime !== 'wsl'
    )
  }
  if (provider === 'codex') {
    return (settings.codexManagedAccounts ?? []).some(
      (account) => account.id === accountId && account.managedHomeRuntime !== 'wsl'
    )
  }
  return (settings.openCodeAccountIds ?? []).some(
    (id) => id.toLowerCase() === accountId.toLowerCase()
  )
}

const warned = new Set<string>()

/**
 * The bot's own account for a session in `workspaceId`, or null to follow this computer's
 * selection: no bot there, a bot without one, or one whose account was removed since. A removed
 * account never stops the bot; the log and the bot's settings say it is on the computer's account.
 */
export function botSessionAccountId(
  sources: BotSessionAccountSources,
  provider: BotAccountProvider,
  workspaceId: string | null | undefined
): string | null {
  const bots = sources.bots()
  // Most hosts pin nothing: skip the lineage walk.
  if (!bots.some((bot) => bot.accounts?.[provider])) {
    return null
  }
  const bot = botWorkedForIn(bots, sources.lineage(), workspaceId)
  const accountId = bot?.accounts?.[provider]
  if (!bot || !accountId) {
    return null
  }
  const key = `${bot.id}:${provider}:${accountId}`
  if (botAccountAvailable(sources.settings(), provider, accountId)) {
    warned.delete(key)
    return accountId
  }
  if (!warned.has(key)) {
    warned.add(key)
    console.warn(
      `[bots] ${bot.name}'s own ${provider} account is no longer saved on this computer; its sessions use the computer's selected account until another is picked in the bot's settings`
    )
  }
  return null
}
