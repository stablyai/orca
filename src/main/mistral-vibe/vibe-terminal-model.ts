import { delimiter, join } from 'node:path'
import { homedir } from 'node:os'
import type { AgentStartupPlanInputs } from '../../shared/agent-launch/startup/agent-startup-plan-inputs'
import { resolveExecutableCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { applyManagedDataAccountEnvironment } from '../managed-data-accounts/launch-environment'
import { runAgentModelCatalogSession } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'
import { connectVibeAppServer } from './vibe-app-server-connection'
import { vibeListedModels } from './vibe-session-options'
import { vibeObject } from './vibe-wire-values'
import { requireListedVibeModel } from './vibe-model-admission'

export async function checkVibeTerminalModel(options: {
  inputs: AgentStartupPlanInputs
  cwd: string
  isWsl?: boolean
  signal?: AbortSignal
}): Promise<void> {
  const { inputs, cwd, signal } = options
  const model = inputs.sessionOptions?.model
  if (inputs.agent !== 'mistral-vibe' || typeof model !== 'string') {
    return
  }
  if (inputs.isRemote || options.isWsl || process.platform !== inputs.platform) {
    throw new OrchestrationError(
      'capability_unsupported',
      'Mistral Vibe model selection needs a catalog on the terminal execution host.'
    )
  }
  const env = { ...inputs.agentEnv }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !Object.hasOwn(env, key)) {
      env[key] = value
    }
  }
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
  const effort = inputs.sessionOptions?.effort
  requireListedVibeModel(models, model, typeof effort === 'string' ? effort : undefined)
}
