import { normalizeAgentAccessEnvironment } from './project-agent-access-environment'
import {
  claudeEnvironmentOverridesAccount,
  claudeLaunchLogin
} from './claude-settings-account-access'
import { recognizeAgentLaunchCommand } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import { readAgentAccessFile } from './agent-access-settings-reader'
import { homedir } from 'node:os'
import { isAbsolute, join, win32 } from 'node:path'
import {
  accountProvider,
  agentAccessDenial,
  agentNeedsAccountVerification,
  hasAgentAccessRules,
  AgentAccessPolicySchema,
  type AgentAccessPolicy
} from '../../../shared/agent-accounts/access/agent-access-policy'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { readCodexAuthIdentity } from '../../codex-accounts/credentials/codex-auth-identity'
import { isCodexSubscriptionAuth } from '../../codex-accounts/credentials/codex-account-identity'
import { projectAgentAccessScope, type AgentAccessScopeStore } from './project-agent-access-scope'
import { ProjectAgentAccessError } from './project-agent-access-error'
import { codexSettingsOverrideAccount } from './codex-settings-account-access'
import { agentAccessCommandAgent, agentAccessCommandContext } from './agent-access-command-args'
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

function policyProjectIds(policy: AgentAccessPolicy | undefined, agent: string): Set<string> {
  return new Set([
    ...Object.keys(policy?.projects ?? {}).filter(
      (id) => policy?.projects[id].agents !== undefined
    ),
    ...Object.values(policy?.accounts[accountProvider(agent)] ?? {}).flat()
  ])
}

function scopeCoversPolicy(
  projectIds: ReadonlySet<string>,
  policy: AgentAccessPolicy | undefined,
  agent: string
) {
  return [...policyProjectIds(policy, agent)].every((id) => projectIds.has(id))
}

async function resolveAccess(input: ProjectAgentAccessInput) {
  const { store } = input
  if (!store || (!input.agent && !input.command)) {
    return
  }
  const rawPolicy = store.getSettings().agentAccessPolicy
  if (rawPolicy === undefined) {
    return
  }
  const initialPolicy = AgentAccessPolicySchema.safeParse(rawPolicy)
  if (initialPolicy.success && !hasAgentAccessRules(initialPolicy.data)) {
    return
  }
  const commandContext = agentAccessCommandContext(
    input.command,
    input.env ?? process.env,
    input.cwd,
    input.shell
  )
  const recognized =
    recognizeAgentLaunchCommand(commandContext?.command ?? input.command, {
      includeHeadlessOneShot: true
    })?.agent ?? agentAccessCommandAgent(input.command, input.shell)
  const agent = recognized ?? input.agent
  if (!agent) {
    return
  }
  if (!initialPolicy.success) {
    throw new ProjectAgentAccessError('Agent access: the saved policy could not be verified.')
  }
  const policy = initialPolicy.data
  if (input.connectionId) {
    throw new ProjectAgentAccessError(
      'Agent access: this SSH host cannot verify the project policy. Launch through its Orca runtime.'
    )
  }
  if (!input.cwd) {
    throw new ProjectAgentAccessError('Agent access: the launch directory could not be verified.')
  }
  const relevantProjectIds = policyProjectIds(policy, agent)
  const directories = [...new Set([input.cwd, ...(commandContext?.scopeCwds ?? [])])]
  const scopes = await Promise.all(
    directories.map((cwd) =>
      projectAgentAccessScope(store, input.workspaceId ?? '', cwd, relevantProjectIds)
    )
  ).catch(() => {
    throw new ProjectAgentAccessError('Agent access: project ownership could not be verified.')
  })
  const scope = {
    projectIds: [...new Set(scopes.flatMap((scope) => scope.projectIds))],
    ancestorProjectScopes: [
      ...scopes.flatMap((scope) => scope.ancestorProjectScopes),
      ...(scopes.length > 1 ? scopes.map((scope) => scope.projectIds) : [])
    ]
  }
  if (
    input.command &&
    (!commandContext || (accountProvider(agent) === 'codex' && commandContext.args === null))
  ) {
    const policy = readAccessPolicy(store)
    if (!hasAgentAccessRules(policy)) {
      return
    }
    // An opaque setup or Codex --cd expansion could move the launch outside the checked project.
    const reason = agentAccessDenial({ policy, ...scope, agent })
    throw new ProjectAgentAccessError(
      `Agent access: ${reason ?? 'the launch directory could not be verified.'}`
    )
  }
  return { store, agent, scope, commandContext, recognized, relevantProjectIds }
}

/** Reject prohibited agents before creating a surface; final spawn still verifies the account. */
export async function assertProjectAgentAllowed(input: ProjectAgentAccessInput): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const access = await resolveAccess(input)
    if (!access) {
      return
    }
    const policy = readAccessPolicy(access.store)
    if (!scopeCoversPolicy(access.relevantProjectIds, policy, access.agent)) {
      continue
    }
    for (const id of access.scope.projectIds) {
      const agents = policy?.projects[id]?.agents
      if (agents && !agents[accountProvider(access.agent)]) {
        throw new ProjectAgentAccessError(
          `Agent access: ${access.agent} is not allowed in this project.`
        )
      }
    }
    return
  }
  throw new ProjectAgentAccessError('Agent access: project ownership changed during verification.')
}

export async function assertProjectAgentAccess(input: ProjectAgentAccessInput): Promise<void> {
  await checkProjectAgentAccess(input)
}

export async function checkProjectAgentAccess(input: ProjectAgentAccessInput): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const access = await resolveAccess(input)
    if (!access) {
      return false
    }
    const { store, agent, scope, commandContext } = access
    // Ownership resolution can yield while the project gains or loses an account allowlist.
    const policy = readAccessPolicy(store)
    const enforceAccountAccess = agentNeedsAccountVerification(policy, scope.projectIds, agent)
    const args = input.command
      ? access.recognized
        ? (commandContext?.args ?? null)
        : null
      : (input.args ?? [])
    const accountId = input.identity
      ? input.identity.accountId
      : enforceAccountAccess
        ? input.wsl || args === null
          ? undefined
          : await verifiedLaunchAccount(
              store,
              accountProvider(agent),
              commandContext?.env ?? input.env ?? process.env,
              commandContext?.cwd ?? input.cwd,
              args
            )
        : undefined
    const currentPolicy = enforceAccountAccess && !input.identity ? readAccessPolicy(store) : policy
    if (!currentPolicy || !hasAgentAccessRules(currentPolicy)) {
      return false
    }
    if (!scopeCoversPolicy(access.relevantProjectIds, currentPolicy, agent)) {
      continue
    }
    const denial = agentAccessDenial({ policy: currentPolicy, ...scope, agent, accountId })
    if (denial) {
      throw new ProjectAgentAccessError(`Agent access: ${denial}`)
    }
    return agentNeedsAccountVerification(currentPolicy, scope.projectIds, agent)
  }
  throw new ProjectAgentAccessError('Agent access: project ownership changed during verification.')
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
  const selectedHome = provider === 'claude' ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME
  const absolute =
    process.platform === 'win32'
      ? (path: string) => win32.isAbsolute(path) && !/^[\\/]$/.test(win32.parse(path).root)
      : isAbsolute
  if (selectedHome !== undefined && (provider !== 'claude' || selectedHome !== '')) {
    if (!absolute(selectedHome)) {
      return undefined
    }
  } else if (
    [env.HOME, ...(process.platform === 'win32' ? [env.USERPROFILE] : [])].some(
      (home) => home !== undefined && !absolute(home)
    ) ||
    (process.platform === 'win32' &&
      env.HOME !== undefined &&
      win32.normalize(env.HOME).toLowerCase() !==
        win32.normalize(env.USERPROFILE ?? homedir()).toLowerCase())
  ) {
    return undefined
  }
  const home = (process.platform === 'win32' ? env.USERPROFILE : env.HOME) ?? homedir()
  const verificationEnv = { ...env, HOME: home }
  const settings = store.getSettings()
  if (provider === 'claude') {
    if (!settings.claudeManagedAccounts?.length) {
      return undefined
    }
    if (claudeEnvironmentOverridesAccount(verificationEnv)) {
      return undefined
    }
    const login = await claudeLaunchLogin(verificationEnv, cwd, args, additionalSettings)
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
    if (await codexSettingsOverrideAccount(verificationEnv, args, cwd)) {
      return undefined
    }
    const codexHome = env.CODEX_HOME ?? join(home, '.codex')
    const auth = await readAgentAccessFile(join(codexHome, 'auth.json')).catch(() => null)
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
