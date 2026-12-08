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
import { CLAUDE_AUTH_ENV_VARS } from '../../claude-accounts/runtime-auth/environment'
import { projectAgentAccessScope, type AgentAccessScopeStore } from './project-agent-access-scope'
import { ProjectAgentAccessError } from './project-agent-access-error'

type AccountAccessSettings = Partial<
  Pick<GlobalSettings, 'agentAccessPolicy' | 'claudeManagedAccounts' | 'codexManagedAccounts'>
>
type AgentAccessStore = AgentAccessScopeStore & { getSettings: () => AccountAccessSettings }

export async function assertProjectAgentAccess(input: {
  store: AgentAccessStore | null | undefined
  workspaceId?: string
  cwd?: string
  agent: string | null | undefined
  env?: Readonly<NodeJS.ProcessEnv>
  connectionId?: string | null
}): Promise<void> {
  const { store, agent } = input
  if (!store || !agent) {
    return
  }
  const raw = store.getSettings().agentAccessPolicy
  if (raw === undefined) {
    return
  }
  const parsed = AgentAccessPolicySchema.safeParse(raw)
  if (!parsed.success) {
    throw new ProjectAgentAccessError('Agent access: the saved policy could not be verified.')
  }
  const policy = parsed.data
  if (!hasAgentAccessRules(policy)) {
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
  const projectIds = await projectAgentAccessScope(store, input.workspaceId ?? '', input.cwd).catch(
    () => {
      throw new ProjectAgentAccessError('Agent access: project ownership could not be verified.')
    }
  )
  const accountId = agentNeedsAccountVerification(policy, projectIds, agent)
    ? await verifiedLaunchAccount(store, accountProvider(agent), input.env ?? process.env)
    : undefined
  const denial = agentAccessDenial({ policy, projectIds, agent, accountId })
  if (denial) {
    throw new ProjectAgentAccessError(`Agent access: ${denial}`)
  }
}

async function verifiedLaunchAccount(
  store: { getSettings: () => AccountAccessSettings },
  provider: string,
  env: Readonly<NodeJS.ProcessEnv>
): Promise<string | undefined> {
  const settings = store.getSettings()
  if (provider === 'claude') {
    if (
      CLAUDE_AUTH_ENV_VARS.some((key) => env[key]) ||
      ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'].some(
        (key) => env[key] === '1' || env[key] === 'true'
      ) ||
      /authorization|x-api-key|api-key|bearer/i.test(env.ANTHROPIC_CUSTOM_HEADERS ?? '')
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
    if (env.OPENAI_API_KEY) {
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
