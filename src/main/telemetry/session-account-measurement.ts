import { isPlainRecord } from '../../shared/validation/plain-record'
import { claudeConfigFolderKey } from '../../shared/agent-accounts/claude/claude-pane-account-folder'
import {
  parseClaudeCliVersion,
  claudeVersionReaches
} from '../claude/cli-capabilities/claude-hook-event-versions'
import type { ClaudeSession } from '../claude/structured/claude-structured-session-state'
import { claudeUsesExternalAuth } from '../claude/structured/startup/claude-external-auth'
import type { ClaudeInitializeFacts } from '../claude/structured/startup/claude-structured-session-startup'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../claude-accounts/sign-in/claude-account-folder'
import { sessionStartStore } from './client'

export type Measurement = { actual?: string | null; reason?: 'old_cli' | 'account_unreported' }
export async function measureClaudeAccount(
  launch: Pick<
    ClaudeSession['initialization'],
    'claudeConfigDir' | 'customProgram' | 'launchExternalAuth'
  >,
  facts: Pick<ClaudeInitializeFacts, 'initialization' | 'init' | 'settingsAuthSnapshot'>
): Promise<Measurement> {
  const { initialization, init, settingsAuthSnapshot } = facts
  const version =
    isPlainRecord(initialization) && typeof initialization.claude_code_version === 'string'
      ? parseClaudeCliVersion(initialization.claude_code_version)
      : null
  if (version && !claudeVersionReaches(version, '2.1.69')) {
    return { reason: 'old_cli' }
  }
  if (
    launch.customProgram ||
    claudeUsesExternalAuth({
      launch: launch.launchExternalAuth,
      initialization,
      init,
      settingsSnapshot: settingsAuthSnapshot
    })
  ) {
    return {}
  }
  if (!isPlainRecord(initialization) || !isPlainRecord(initialization.account)) {
    return { reason: 'account_unreported' }
  }
  const { email, accountUuid, organizationUuid } = initialization.account
  let user =
    typeof accountUuid === 'string' &&
    accountUuid &&
    typeof organizationUuid === 'string' &&
    organizationUuid
      ? { id: accountUuid, organizationUuid }
      : undefined
  if (!user && (typeof email !== 'string' || !email)) {
    return { reason: 'account_unreported' }
  }
  const router = getClaudeProfileRouter()
  const home = launch.claudeConfigDir
  const system =
    router && claudeConfigFolderKey(home) === claudeConfigFolderKey(router.systemDefaultHome())
  if (router && (system || !user)) {
    const login = await readClaudeFolderLoginAsync(
      await claudeStateFileAsync(home, router.userHome)
    )
    // A reported ID outranks email, which can be shared across workspaces.
    const matches = user
      ? login?.claudeUser?.id === user.id &&
        login.claudeUser.organizationUuid === user.organizationUuid
      : typeof email === 'string' && login?.email.toLowerCase() === email.toLowerCase()
    if (matches) {
      if (system) {
        return { actual: null }
      }
      user = login?.claudeUser
    }
  }
  if (!user) {
    return {}
  }
  const { id, organizationUuid: org } = user
  const rows = sessionStartStore()
    ?.getSettings()
    .claudeManagedAccounts?.filter(
      (row) => row.claudeUser?.id === id && row.claudeUser.organizationUuid === org
    )
  return { actual: rows?.length === 1 ? rows[0].id : undefined }
}

export function measureCodexAccount(reply: unknown): Measurement {
  if (!isPlainRecord(reply) || !isPlainRecord(reply.account)) {
    return {}
  }
  const { accountId } = reply.account
  if (typeof accountId !== 'string' || !accountId) {
    return {}
  }
  const rows = sessionStartStore()
    ?.getSettings()
    .codexManagedAccounts?.filter((row) => row.providerAccountId === accountId)
  return { actual: rows?.length === 1 ? rows[0].id : undefined }
}
