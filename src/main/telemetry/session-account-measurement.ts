import { isPlainRecord } from '../../shared/validation/plain-record'
import { claudeConfigFolderKey } from '../../shared/agent-accounts/claude/claude-pane-account-folder'
import { claudeVersionReaches } from '../claude/cli-capabilities/claude-hook-event-versions'
import type { ClaudeSession } from '../claude/structured/claude-structured-session-state'
import { claudeUsesExternalAuth } from '../claude/structured/startup/claude-external-auth'
import type { ClaudeInitializeFacts } from '../claude/structured/startup/claude-structured-session-startup'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../claude-accounts/sign-in/claude-account-folder'
import { sessionStartStore } from './client'

export type Measurement = { actual?: string | null; oldCli?: boolean }
export async function measureClaudeAccount(
  launch: Pick<
    ClaudeSession['initialization'],
    'claudeConfigDir' | 'customProgram' | 'launchExternalAuth'
  >,
  facts: Pick<ClaudeInitializeFacts, 'initialization' | 'init' | 'settingsAuthSnapshot'>
): Promise<Measurement> {
  const { initialization, init, settingsAuthSnapshot } = facts
  const version = init?.message.claude_code_version
  if (typeof version === 'string' && !claudeVersionReaches(version, '2.1.69')) {
    return { oldCli: true }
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
    return { oldCli: true }
  }
  const { email, accountUuid, organizationUuid } = initialization.account
  if (!email && !accountUuid) {
    return { oldCli: !version }
  }
  const router = getClaudeProfileRouter()
  const home = launch.claudeConfigDir
  if (router && claudeConfigFolderKey(home) === claudeConfigFolderKey(router.systemDefaultHome())) {
    return typeof email === 'string' && email ? { actual: null } : {}
  }
  let user: { id: string; organizationUuid: string } | undefined
  if (typeof accountUuid === 'string' && typeof organizationUuid === 'string') {
    user = { id: accountUuid, organizationUuid }
  } else if (typeof email === 'string' && email && router) {
    // The SDK can omit the UUID. Require the child's reply to agree with its live login.
    const login = await readClaudeFolderLoginAsync(
      await claudeStateFileAsync(home, router.userHome)
    )
    if (login?.email.toLowerCase() === email.toLowerCase()) {
      user = login.claudeUser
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
