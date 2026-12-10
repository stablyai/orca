import { delimiter, join } from 'node:path'
import { homedir } from 'node:os'
import type { AgentStartupPlanInputs } from '../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { resolveExecutableCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { applyManagedDataAccountEnvironment } from '../managed-data-accounts/launch-environment'
import { getManagedDataAccountService } from '../managed-data-accounts/service'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID
} from '../../shared/agent-launch/environment/managed-data-account-resume'
import { runAgentModelCatalogSession } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'
import { connectVibeAppServer } from './vibe-app-server-connection'
import { vibeListedModels } from './vibe-session-options'
import { vibeObject } from './vibe-wire-values'
import { requireListedVibeModel } from './vibe-model-admission'

export async function prepareVibeTerminalModel(options: {
  inputs: AgentStartupPlanInputs
  cwd: string
  accountEnv?: Readonly<Record<string, string>>
  isWsl?: boolean
  signal?: AbortSignal
}): Promise<AgentStartupPlanInputs> {
  const { inputs, cwd, signal } = options
  const model = inputs.sessionOptions?.model
  const effort = inputs.sessionOptions?.effort
  if (inputs.isRemote || options.isWsl || process.platform !== inputs.platform) {
    throw new OrchestrationError(
      'capability_unsupported',
      'Mistral Vibe model selection needs a catalog on the terminal execution host.'
    )
  }
  const env = { ...inputs.agentEnv, ...options.accountEnv }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !Object.hasOwn(env, key)) {
      env[key] = value
    }
  }
  const accountId =
    env[MANAGED_DATA_ACCOUNT_RESUME_ENV] ||
    getManagedDataAccountService().list('mistral-vibe').activeAccountId ||
    SYSTEM_DATA_ACCOUNT_RESUME_ID
  env[MANAGED_DATA_ACCOUNT_RESUME_ENV] = accountId
  applyManagedDataAccountEnvironment(env, { launchAgent: 'mistral-vibe' })
  const pathKey = resolvePathEnvKey(env, process.platform)
  const pathEnv = [env[pathKey], env.UV_TOOL_BIN_DIR, join(homedir(), '.local', 'bin')]
    .filter(Boolean)
    .join(delimiter)
  const command = await resolveExecutableCommandAsync('vibe-app-server', { pathEnv, signal })
  if (!command) {
    throw new OrchestrationError(
      'agent_unconfigured',
      'Install vibe-app-server to verify Mistral Vibe launch options.'
    )
  }
  const envToDelete = Object.keys(process.env).filter((key) => !Object.hasOwn(env, key))
  const models = await runAgentModelCatalogSession(
    () => connectVibeAppServer({ command, cwd, env, envToDelete, args: [] }, {}),
    async (connection) => {
      const response = vibeObject(
        await connection.requestSessionFreeExtension('config/read', { cwd })
      )
      return vibeListedModels(vibeObject(response.config))
    },
    { label: 'Mistral Vibe terminal model', signal }
  )
  const selected = model ?? models.find((option) => option.isDefault)?.id
  if (
    typeof selected !== 'string' ||
    !selected ||
    (effort !== undefined && typeof effort !== 'string')
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'Select a listed Mistral Vibe model and thinking level.'
    )
  }
  requireListedVibeModel(models, selected, effort)
  // The account can switch while a new workspace is being created.
  return {
    ...inputs,
    agentEnv: { ...inputs.agentEnv, [MANAGED_DATA_ACCOUNT_RESUME_ENV]: accountId }
  }
}
