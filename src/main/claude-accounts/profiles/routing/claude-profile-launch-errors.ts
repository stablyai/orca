import { lstat } from 'node:fs/promises'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_MISSING_MESSAGE,
  CLAUDE_PROFILE_SETUP_FAILED_MESSAGE
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { ClaudeRuntimeAuthPreparation } from '../../runtime-auth/runtime-auth-types'
import type { ClaudeProfileRouter } from './claude-profile-router'

export function claudeProfileMissing(): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(new Error(CLAUDE_PROFILE_MISSING_MESSAGE), {
    reason: 'claudeAccountFolderMissing'
  })
}

export function claudeProfileSetupFailed(): AgentSessionPreSpawnError {
  return new AgentSessionPreSpawnError(new Error(CLAUDE_PROFILE_SETUP_FAILED_MESSAGE), {
    reason: 'claudeAccountSetupFailed'
  })
}

function sameClaudeHostAccount(
  before: ClaudeManagedAccount,
  after: ClaudeManagedAccount | undefined
): boolean {
  return (
    after !== undefined &&
    after.managedAuthRuntime !== 'wsl' &&
    after.id === before.id &&
    after.email === before.email &&
    after.managedAuthPath === before.managedAuthPath &&
    (after.organizationUuid ?? null) === (before.organizationUuid ?? null) &&
    after.createdAt === before.createdAt &&
    after.lastAuthenticatedAt === before.lastAuthenticatedAt
  )
}

function claudeSystemLaunchPreparation(systemDefaultHome: string): ClaudeRuntimeAuthPreparation {
  return {
    configDir: systemDefaultHome,
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: {},
    provenance: 'system',
    readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
  }
}

/** Prepare one explicit host Claude target without writing selected-host. */
export async function claudeAccountLaunchPreparation(
  router: Pick<
    ClaudeProfileRouter,
    | 'accountLogin'
    | 'coveredBySystemDefault'
    | 'prepareAccount'
    | 'savedAccount'
    | 'systemDefaultHome'
  >,
  accountId: string | null,
  envReady: Promise<unknown>
): Promise<ClaudeRuntimeAuthPreparation> {
  if (accountId === null) {
    await envReady
    return claudeSystemLaunchPreparation(router.systemDefaultHome())
  }
  const savedBefore =
    accountId.length > 0 && accountId.trim() === accountId
      ? router.savedAccount(accountId)
      : undefined
  if (!savedBefore || savedBefore.managedAuthRuntime === 'wsl') {
    throw claudeProfileMissing()
  }
  if (!router.accountLogin(accountId)) {
    await envReady
  }
  if (!sameClaudeHostAccount(savedBefore, router.savedAccount(accountId))) {
    throw claudeProfileMissing()
  }
  if (router.coveredBySystemDefault(accountId)) {
    return claudeSystemLaunchPreparation(router.systemDefaultHome())
  }
  let home: string
  try {
    home = await router.prepareAccount(accountId)
  } catch (error) {
    throw isAgentSessionPreSpawnError(error) ? error : claudeProfileSetupFailed()
  }
  const homeReady = (await lstat(home).catch(() => null))?.isDirectory() === true
  if (!homeReady || !sameClaudeHostAccount(savedBefore, router.savedAccount(accountId))) {
    throw claudeProfileMissing()
  }
  return {
    configDir: home,
    runtime: 'host',
    wslDistro: null,
    wslLinuxConfigDir: null,
    envPatch: { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home },
    provenance: `profile:${accountId}`,
    readingAccount: { accountId, runtime: 'host', wslDistro: null }
  }
}
