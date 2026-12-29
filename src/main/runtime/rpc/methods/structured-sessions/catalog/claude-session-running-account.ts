import { getManagedAccountDisplayName } from '#shared/agent-accounts/managed-account-display-names'
import {
  agentSessionAccountHome,
  agentSessionAccountHomesEqual
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionUsageAccount } from '#shared/agent-session/lifecycle/accounts/agent-session-account-usage'
import { acquiredAgentSessionAccount } from '#shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { getClaudeProfileRouter } from '../../../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../../../../claude-accounts/sign-in/claude-account-folder'
import { CLAUDE_STRUCTURED_AGENT } from '../../../../../claude/structured/claude-structured-agent-definition'
import type { SessionAccountUsageReader } from './structured-agent-session-account-usage'

type RunningAccountRequest = Omit<Parameters<SessionAccountUsageReader>[0], 'signal'>

/** The account the chat's live Claude process started under, when a launch now would use another. */
export async function claudeRunningAccountElsewhere(
  request: RunningAccountRequest
): Promise<AgentSessionUsageAccount | undefined> {
  const liveProcess = (): string | undefined => {
    const lease = request.host.deps.store.getRecord(request.record.sessionId)?.lease
    return lease?.claimStatus === 'live' ? lease.ownerProcess?.spawnToken : undefined
  }
  const before = liveProcess()
  const account = await readRunningAccountElsewhere(request)
  // The chat may have relaunched on another account meanwhile.
  return before === liveProcess() ? account : undefined
}

async function readRunningAccountElsewhere({
  host,
  record: saved,
  runtime
}: RunningAccountRequest): Promise<AgentSessionUsageAccount | undefined> {
  const router = getClaudeProfileRouter()
  // The chat may have relaunched while its quota was read.
  const record = host.deps.store.getRecord(saved.sessionId)
  // A stopped chat keeps its last receipt.
  if (!router || record?.lease.claimStatus !== 'live') {
    return undefined
  }
  const recipe = acquiredAgentSessionAccount(record)?.recipe
  const next = await host.deps.launchAccountHome?.(record, 'identity').catch(() => null)
  // Homes, not ids: a saved account can launch through a matching System default login.
  if (
    !recipe ||
    !next ||
    agentSessionAccountHomesEqual(
      agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, recipe.home),
      next
    )
  ) {
    return undefined
  }
  if (recipe.route === 'managed') {
    const id = recipe.accountId
    const settings = runtime.parts.host.requireStore().getSettings()
    return {
      kind: 'managed',
      email: router.savedAccount(id)?.email || router.accountLogin(id)?.email || '',
      displayName: getManagedAccountDisplayName(settings.managedAccountDisplayNames, 'claude', id)
    }
  }
  const login = await readClaudeFolderLoginAsync(
    await claudeStateFileAsync(recipe.configDir ?? undefined, router.userHome)
  )
  return {
    kind: recipe.home === router.systemDefaultHome() ? 'system' : 'shared',
    email: login?.email
  }
}
