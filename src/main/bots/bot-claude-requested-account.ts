// Which account a Claude native chat launches under: a bot's or automation's own, a worker's starter's,
// or a plugin's pick. Asked for every chat, so a plugin sees plain workspace chats too.
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { ResolvedLaunchAccount } from '../../shared/agent-accounts/launch-account-ref'
import type { RateLimitState } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { automationOfSession } from './bot-run-session-automation'
import {
  resolveLaunchAccount,
  type LaunchAccountSettings
} from '../claude-accounts/selection/launch-account-resolution'

export type ClaudeAccountLookupStore = {
  getBots?: () => readonly Bot[]
  /** The saved Claude accounts a bot's `account` names. */
  getSettings?: () => LaunchAccountSettings
  /** A workspace an automation created names that automation, for chats that have no bot. */
  getWorktreeMeta?: (id: string) => { automationProvenance?: { automationId: string } } | undefined
  listAutomations?: () => readonly { id: string; account?: string; accountFallback?: 'host' }[]
}

export type ClaudeUsageReader = () => Promise<Pick<
  RateLimitState,
  'claude' | 'inactiveClaudeAccounts'
> | null>

export function claudeRequestedAccountResolver(deps: {
  store: () => ClaudeAccountLookupStore
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  botById: (botId: string) => Bot | undefined
  /** The bot whose chat started this worker (`worker-start`), when one did. */
  workerStarterBotId?: (record: AgentSessionRecord) => string | null
  /** The usage Orca already holds, for the account hook; never fetches. */
  readUsage?: ClaudeUsageReader
}): (record: AgentSessionRecord) => Promise<ResolvedLaunchAccount | null> {
  return async (record) => {
    const store = deps.store()
    const settings = store.getSettings?.()
    if (!settings) {
      return null
    }
    const workspaceId = record.location.workspaceId
    // A worker started by a bot inherits that bot's account, not the host's selection.
    const starterId = deps.botOfRecord(record) ? null : deps.workerStarterBotId?.(record)
    const bot = deps.botOfRecord(record) ?? (starterId ? deps.botById(starterId) : null) ?? null
    // A run an automation started in a bot's home is named by its launch; a chat with no bot may still
    // be an automation's, and its workspace says which. The automation's account wins over the bot's.
    const automationId =
      automationOfSession(record.sessionId) ??
      (bot ? undefined : store.getWorktreeMeta?.(workspaceId)?.automationProvenance?.automationId)
    const automation = automationId
      ? store.listAutomations?.().find((candidate) => candidate.id === automationId)
      : undefined
    const fallback = automation?.account
      ? automation.accountFallback
      : bot?.account
        ? bot.accountFallback
        : undefined
    return resolveLaunchAccount(
      {
        agent: record.provider,
        workspaceId,
        ...(bot ? { botId: bot.id } : {}),
        ...(bot?.account ? { bot: bot.account } : {}),
        ...(automationId ? { automationId } : {}),
        ...(automation?.account ? { automation: automation.account } : {}),
        ...(fallback ? { fallback } : {})
      },
      settings,
      deps.readUsage
    )
  }
}
