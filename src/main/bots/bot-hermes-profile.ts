import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { isLegacyAgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

/** Catalog requests already name the bot's own folder on the runtime serving it. */
export function hermesProfileForBotWorkspace(
  runtime: OrcaRuntimeService,
  agent: string,
  worktree: string | { repo: string } | undefined
): string | undefined {
  if (agent !== 'hermes' || typeof worktree !== 'string') {
    return undefined
  }
  return runtime.bots
    .list()
    .find(
      (bot) => bot.agent === agent && `id:${folderWorkspaceKey(bot.folderWorkspaceId)}` === worktree
    )?.hermesProfile
}

export function botChatMatchesAgentAndProfile(
  bot: Pick<Bot, 'agent' | 'hermesProfile'>,
  record: Pick<AgentSessionRecord, 'provider' | 'accountHome'> | null | undefined
): boolean {
  if (record?.provider !== bot.agent) {
    return false
  }
  const home = record.accountHome
  const profile = isLegacyAgentSessionAccountHome(home) ? home.hermesProfile : undefined
  return bot.agent !== 'hermes' || profile === bot.hermesProfile
}
