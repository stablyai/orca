import { normalizeAgentAccessEnvironment } from './project-agent-access-environment'
import {
  claudeEnvironmentOverridesAccount,
  claudeSettingsOverrideAccount
} from './claude-settings-account-access'
import { recognizeAgentLaunchCommand } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  accountProvider,
  agentAccessDenial,
  agentNeedsAccountVerification,
  hasAgentAccessRules,
  AgentAccessPolicySchema
} from '../../../shared/agent-accounts/access/agent-access-policy'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  claudeStateFileAsync,
  readClaudeFolderLoginAsync
} from '../../claude-accounts/sign-in/claude-account-folder'
import { readCodexAuthIdentity } from '../../codex-accounts/credentials/codex-auth-identity'
import { isCodexSubscriptionAuth } from '../../codex-accounts/credentials/codex-account-identity'
import { projectAgentAccessScope, type AgentAccessScopeStore } from './project-agent-access-scope'
import { ProjectAgentAccessError } from './project-agent-access-error'
import { codexSettingsOverrideAccount } from './codex-settings-account-access'
import { agentAccessCommandArgs } from './agent-access-command-args'
import type { AgentStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'

type AccountAccessSettings = Partial<
  Pick<GlobalSettings, 'agentAccessPolicy' | 'claudeManagedAccounts' | 'codexManagedAccounts'>
>
export type AgentAccessStore = AgentAccessScopeStore & { getSettings: () => AccountAccessSettings }

type ProjectAgentAccessInput = {
  store: AgentAccessStore | null | undefined
  workspaceId?: string
  cwd?: string
  agent: string | null | undefined
  command?: string
  args?: readonly string[]
  shell?: AgentStartupShell
  identity?: { accountId: string | null }
  env?: Readonly<NodeJS.ProcessEnv>
  connectionId?: string | null
  wsl?: boolean
}

function readAccessPolicy(store: AgentAccessStore) {
  const raw = store.getSettings().agentAccessPolicy
  if (raw === undefined) {
    return undefined
  }
  const parsed = AgentAccessPolicySchema.safeParse(raw)
  if (!parsed.success) {
    throw new ProjectAgentAccessError('Agent access: the saved policy could not be verified.')
  }
  return parsed.data
}

async function resolveAccess(input: ProjectAgentAccessInput) {
  const { store } = input
  const agent = recognizeAgentLaunchCommand(input.command)?.agent ?? input.agent
  if (!store || !agent) {
    return
  }
  const policy = readAccessPolicy(store)
  if (!policy || !hasAgentAccessRules(policy)) {
    return
  }
  if (input.connectionId) {
    throw new ProjectAgentAccessError(
      'Agent access: this SSH host cannot verify the project policy. Launch through its Orca runtime.'
    )
  }
  if (!input.cwd) {
    throw new ProjectAgentAccessError('Agent access: the launch directory could not be verified.')
  }
  const scope = await projectAgentAccessScope(store, input.workspaceId ?? '', input.cwd).catch(
    () => {
      throw new ProjectAgentAccessError('Agent access: project ownership could not be verified.')
    }
  )
  return { store, agent, policy, scope }
}

/** Reject prohibited agents before creating a surface; final spawn still verifies the account. */
export async function assertProjectAgentAllowed(input: ProjectAgentAccessInput): Promise<void> {
  const access = await resolveAccess(input)
  if (!access) {
    return
  }
  const policy = readAccessPolicy(access.store)
  for (const id of access.scope.projectIds) {
    const agents = policy?.projects[id]?.agents
    if (agents && !agents[accountProvider(access.agent)]) {
      throw new ProjectAgentAccessError(
        `Agent access: ${access.agent} is not allowed in this project.`
      )
    }
  }
}

export async function assertProjectAgentAccess(input: ProjectAgentAccessInput): Promise<void> {
  await checkProjectAgentAccess(input)
}

export async function checkProjectAgentAccess(input: ProjectAgentAccessInput): Promise<boolean> {
  const access = await resolveAccess(input)
  if (!access) {
    return false
  }
  const { store, agent, policy, scope } = access
  const enforceAccountAccess = agentNeedsAccountVerification(policy, scope.projectIds, agent)
  const args = input.args ?? agentAccessCommandArgs(input.command, input.shell)
  const accountId = input.identity
    ? input.identity.accountId
    : enforceAccountAccess
      ? input.wsl || args === null
        ? undefined
        : await verifiedLaunchAccount(
            store,
            accountProvider(agent),
            input.env ?? process.env,
            input.cwd,
            args
          )
      : undefined
  const currentPolicy = readAccessPolicy(store)
  if (!currentPolicy || !hasAgentAccessRules(currentPolicy)) {
    return false
  }
  const denial = agentAccessDenial({ policy: currentPolicy, ...scope, agent, accountId })
  if (denial) {
    throw new ProjectAgentAccessError(`Agent access: ${denial}`)
  }
  return agentNeedsAccountVerification(currentPolicy, scope.projectIds, agent)
}

export async function verifiedLaunchAccount(
  store: { getSettings: () => AccountAccessSettings },
  provider: string,
  inputEnv: Readonly<NodeJS.ProcessEnv>,
  cwd?: string,
  args: readonly string[] | null = [],
  additionalSettings: readonly unknown[] = []
): Promise<string | undefined> {
  const env = normalizeAgentAccessEnvironment(inputEnv)
  if (!env || args === null) {
    return undefined
  }
  const settings = store.getSettings()
  if (provider === 'claude') {
    if (!settings.claudeManagedAccounts?.length) {
      return undefined
    }
    if (
      claudeEnvironmentOverridesAccount(env) ||
      (await claudeSettingsOverrideAccount(env, cwd, args, additionalSettings))
    ) {
      return undefined
    }
    const login = await readClaudeFolderLoginAsync(
      await claudeStateFileAsync(env.CLAUDE_CONFIG_DIR, env.HOME ?? homedir())
    )
    if (!login) {
      return undefined
    }
    const matches = (settings.claudeManagedAccounts ?? []).filter(
      (account) =>
        account.email.toLowerCase() === login.email.toLowerCase() &&
        (!account.organizationUuid || account.organizationUuid === login.organizationUuid)
    )
    return matches.length === 1 ? matches[0].id : undefined
  }
  if (provider === 'codex') {
    if (!settings.codexManagedAccounts?.length) {
      return undefined
    }
    if (env.OPENAI_API_KEY || (await codexSettingsOverrideAccount(env, args))) {
      return undefined
    }
    const home = env.CODEX_HOME ?? join(env.HOME ?? homedir(), '.codex')
    const auth = await readFile(join(home, 'auth.json'), 'utf8').catch(() => null)
    if (!auth) {
      return undefined
    }
    try {
      if (!isCodexSubscriptionAuth(JSON.parse(auth))) {
        return undefined
      }
    } catch {
      return undefined
    }
    const identity = readCodexAuthIdentity(auth)
    if (!identity?.email) {
      return undefined
    }
    const matches = (settings.codexManagedAccounts ?? []).filter(
      (account) =>
        account.email.toLowerCase() === identity.email?.toLowerCase() &&
        (!account.providerAccountId || account.providerAccountId === identity.providerAccountId) &&
        (!account.workspaceAccountId || account.workspaceAccountId === identity.workspaceAccountId)
    )
    return matches.length === 1 ? matches[0].id : undefined
  }
  return undefined
}
