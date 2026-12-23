// The Claude account a bot's own worker chat is bound to as it is created, so a later pin change
// leaves the worker where it started.
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchMode } from '../../../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import { CLAUDE_BOT_ACCOUNT_UNAVAILABLE_MESSAGE } from '../../../../../../../../shared/agent-accounts/claude/claude-profile-routing'
import { botOfHome } from '../../../../../../../bots/bot-home-membership'
import { botOfSession } from '../../../../../../../bots/bot-session-tabs'
import { getClaudeProfileRouter } from '../../../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { pinnedClaudeAccountState } from '../../../../../../../claude-accounts/profiles/routing/claude-profile-pinned-launch'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { creatorSession } from '../../../messaging/bot-recipient'
import type { LocalWorkerStartRequest } from '../worker-start-input'

/** The calling bot's pinned account, when this start creates a Claude chat and names no `--account`.
 *  A worker's helper follows the bot at the top of its line. */
export async function botWorkerClaudeAccount(
  request: Pick<LocalWorkerStartRequest, 'runtime' | 'db' | 'coordinator' | 'followUp' | 'params'>,
  start: {
    callerWorkspaceId: string
    agent: TuiAgent | undefined
    mode: AgentLaunchMode
  }
): Promise<string | undefined> {
  const { account, terminal } = request.params
  if (account || terminal || start.agent !== 'claude' || start.mode === 'terminal') {
    return undefined
  }
  const claudeAccountId = callerBotClaudeAccount(request, start.callerWorkspaceId)
  if (!claudeAccountId) {
    return undefined
  }
  // A follow-up that reopens its worker keeps that worker's account, whatever the pin's state is
  // now; one that then has to start a fresh chat is checked as it is placed.
  const reopens = request.followUp?.reopen || request.followUp?.retainedChat
  if (!reopens) {
    await assertBotAccountUsable(claudeAccountId)
  }
  return claudeAccountId
}

/** Refuses a bot worker's new chat when its account is gone, signed out or not managed here. */
export async function assertBotAccountUsable(claudeAccountId: string): Promise<void> {
  const router = getClaudeProfileRouter()
  if (!router) {
    throw new OrchestrationError(
      'capability_unsupported',
      "This Orca host does not manage Claude accounts, so it cannot start this worker on its bot's own account. Clear it with `orca bot set --bot <name> --claude-account none`, or start the worker on another agent.",
      { effectsApplied: false }
    )
  }
  if ((await pinnedClaudeAccountState(router, claudeAccountId)) !== 'usable') {
    throw new OrchestrationError('agent_unconfigured', CLAUDE_BOT_ACCOUNT_UNAVAILABLE_MESSAGE, {
      effectsApplied: false,
      reason: 'claudeBotAccountUnavailable'
    })
  }
}

function callerBotClaudeAccount(
  { runtime, db, coordinator }: Pick<LocalWorkerStartRequest, 'runtime' | 'db' | 'coordinator'>,
  callerWorkspaceId: string
): string | undefined {
  const home = botOfHome(runtime.bots, { workspaceId: callerWorkspaceId })
  if (home) {
    return home.claudeAccountId
  }
  const starter = coordinator && creatorSession(db, coordinator).sessionId
  return starter ? botOfSession(runtime.bots, starter)?.claudeAccountId : undefined
}
