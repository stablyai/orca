import type { AgentSecretSandboxStatus } from '../../shared/agent-secrets/agent-secret-sandbox'
import type { CliVaultListResult, CliVaultRunResult } from '../../shared/cli-vault/cli-vault-types'
import type {
  ProjectSecretsListResult,
  ProjectSecretsRunResult
} from '../../shared/cli-vault/project-secrets-agent-types'
import type { Project } from '../../shared/project/project-types'
import type { BrowserPasswordAgentBot } from '../browser-passwords/browser-password-agent-access-rule'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'

export type CliVaultHostCaller = {
  rpc: RpcCallerIdentity | undefined
  agentSessionId: string | undefined
  bot: BrowserPasswordAgentBot
  pairedDeviceId: string | undefined
}

export type CliVaultAgentHost = {
  listProfiles: (caller: Pick<CliVaultHostCaller, 'pairedDeviceId'>) => Promise<CliVaultListResult>
  runProfile: (
    caller: CliVaultHostCaller,
    input: { profile: string; args: string[]; cwd?: string; timeoutMs?: number },
    projects?: readonly Project[]
  ) => Promise<CliVaultRunResult>
  shieldStatus: () => Promise<AgentSecretSandboxStatus>
  listProjectSecrets: (
    projects: readonly Project[],
    caller: Pick<CliVaultHostCaller, 'pairedDeviceId'>,
    params: { projectId?: string; repoId?: string; cwd?: string }
  ) => Promise<ProjectSecretsListResult>
  runProjectSecrets: (
    projects: readonly Project[],
    caller: CliVaultHostCaller,
    params: {
      projectId?: string
      repoId?: string
      secretNames?: string[]
      command: string[]
      cwd: string
      timeoutMs?: number
    }
  ) => Promise<ProjectSecretsRunResult>
}

export type CliVaultAgentHostLoader = () => Promise<CliVaultAgentHost>

let loader: CliVaultAgentHostLoader | null = null

export function setCliVaultAgentHostLoader(next: CliVaultAgentHostLoader | null): void {
  loader = next
}

export const CLI_VAULT_UNAVAILABLE_DETAIL =
  'CLI vault and sealed project secrets live in the Orca desktop app. This host has no sealed vault.'

export async function loadCliVaultAgentHost(): Promise<CliVaultAgentHost | null> {
  return loader ? loader() : null
}
