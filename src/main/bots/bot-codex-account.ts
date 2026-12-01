// Which saved Codex account a bot's chats and workers start on; absent, they follow the selection.
import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import type { StructuredAgentId } from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { DispatchContextRow } from '../runtime/orchestration/db/orchestration-records'
import { dispatchStarterBotId } from './bot-item-dispatch-facts'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { CodexManagedAccount } from '../../shared/agent-accounts/managed-account-types'
import { InvalidArgumentError } from '../runtime/rpc/core'

// Helpers start helpers; past this a chain is broken, not deep.
const MAX_DISPATCH_CHAIN = 32

/** A new chat's pin: the caller's explicit one (a worker's), else the account of the bot whose home
 *  it is in. Only Codex chats pin; a later change to the bot reaches only chats made after it. */
export function codexAccountPinForNewChat(input: {
  agent: StructuredAgentId
  explicit: string | undefined
  bots: readonly Pick<Bot, 'folderWorkspaceId' | 'codexAccountId'>[]
  workspaceId: string
}): string | null {
  if (input.agent !== 'codex') {
    return null
  }
  return input.explicit ?? botOfHomeWorkspace(input.bots, input.workspaceId)?.codexAccountId ?? null
}

/** The Codex account of the bot that started this exact Dispatch, or the Dispatch whose worker
 *  started it (a helper's); never inferred from the worktree's latest Dispatch. */
export function dispatchBotCodexAccountId(
  db: OrchestrationDb,
  dispatchId: string,
  bots: readonly Bot[],
  records?: Parameters<typeof dispatchStarterBotId>[3]
): string | null {
  let current: Pick<DispatchContextRow, 'id' | 'creator_dispatch_id'> | undefined =
    db.getDispatchContextById(dispatchId)
  for (let depth = 0; current && depth < MAX_DISPATCH_CHAIN; depth += 1) {
    const botId = dispatchStarterBotId(db, current.id, bots, records)
    if (botId) {
      return bots.find((bot) => bot.id === botId)?.codexAccountId ?? null
    }
    current = current.creator_dispatch_id
      ? db.getDispatchContextById(current.creator_dispatch_id)
      : undefined
  }
  return null
}

/** Only a saved host account can be a bot's: WSL homes live in a distro its chats do not run in. */
export function assertBotCodexAccountAssignable(
  accounts: readonly Pick<CodexManagedAccount, 'id' | 'managedHomeRuntime'>[],
  accountId: string
): void {
  const account = accounts.find((candidate) => candidate.id === accountId)
  if (!account) {
    throw new InvalidArgumentError(`No saved Codex account has id ${accountId}.`)
  }
  if (account.managedHomeRuntime === 'wsl') {
    throw new InvalidArgumentError(
      'Only a host Codex account can be assigned to a bot, not a WSL one.'
    )
  }
}
