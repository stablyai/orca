import { isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import type { AgentStartupPlanInputs } from '#shared/agent-launch/startup/agent-startup-plan-inputs'
import { analyzeChoiceArgs } from '#shared/agent-launch/choices/agent-choice-args-analysis'
import { resolveStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { resolveVibeTerminalCatalogCommand } from './vibe-terminal-catalog-command'
import { applyManagedDataAccountEnvironment } from '../../../../managed-data-accounts/launch-environment'
import { getManagedDataAccountService } from '../../../../managed-data-accounts/service'
import {
  MANAGED_DATA_ACCOUNT_RESUME_ENV,
  SYSTEM_DATA_ACCOUNT_RESUME_ID
} from '#shared/agent-launch/environment/managed-data-account-resume'
import { runAgentModelCatalogSession } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { connectVibeAppServer } from '../../../../mistral-vibe/vibe-app-server-connection'
import { vibeListedModels } from '../../../../mistral-vibe/vibe-session-options'
import {
  isVibeObject,
  vibeObject
} from '../../../../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { requireListedVibeModel } from './vibe-model-admission'

type VibeModelSelection = Pick<
  AgentStartupPlanInputs,
  'platform' | 'isRemote' | 'agentEnv' | 'sessionOptions' | 'agentArgs' | 'cmdOverrides' | 'shell'
>
export type VibeTerminalCatalogSelection = {
  accountId: string
  model?: string
  effort?: string
  commandOverride?: string
  shell?: AgentStartupPlanInputs['shell']
}

export type PlanVibeCatalogCheck = (
  check: (cwd?: string) => Promise<void>,
  selection: VibeTerminalCatalogSelection
) => Promise<void>

export async function prepareVibeTerminalModel<T extends VibeModelSelection>(options: {
  inputs: T
  cwd: string
  accountEnv?: Readonly<Record<string, string>>
  planVibeCatalogCheck?: PlanVibeCatalogCheck
  isWsl?: boolean
  signal?: AbortSignal
}): Promise<T> {
  const { inputs, cwd, signal } = options
  const commandOverride = inputs.cmdOverrides['mistral-vibe']
  const raw = inputs.agentArgs
    ? analyzeChoiceArgs('mistral-vibe', inputs.agentArgs, [
        resolveStartupShell(inputs.platform, inputs.shell)
      ]).occurrences
    : []
  const rawChoice = (key: 'model' | 'effort') => {
    const matches = raw.filter((entry) => entry.key === key)
    if (matches.length > 1 || (matches.length > 0 && !matches[0].source)) {
      throw new OrchestrationError(
        'invalid_argument',
        'Specify each Mistral Vibe model and thinking flag once with a literal value.'
      )
    }
    return matches[0]?.value
  }
  const model = inputs.sessionOptions?.model ?? rawChoice('model')
  const effort = inputs.sessionOptions?.effort ?? rawChoice('effort')
  if (inputs.agentArgs && model === undefined && effort === undefined) {
    return inputs
  }
  if (inputs.isRemote || options.isWsl || process.platform !== inputs.platform) {
    throw new OrchestrationError(
      'capability_unsupported',
      'Mistral Vibe model selection needs a catalog on the terminal execution host.'
    )
  }
  if (
    (model !== undefined && (typeof model !== 'string' || !model)) ||
    (effort !== undefined && (typeof effort !== 'string' || !effort))
  ) {
    throw new OrchestrationError(
      'invalid_argument',
      'Select a listed Mistral Vibe model and thinking level.'
    )
  }
  const agentEnv = { ...inputs.agentEnv, ...options.accountEnv }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !Object.hasOwn(agentEnv, key)) {
      agentEnv[key] = value
    }
  }
  const accountId =
    agentEnv[MANAGED_DATA_ACCOUNT_RESUME_ENV] ||
    getManagedDataAccountService().list('mistral-vibe').activeAccountId ||
    SYSTEM_DATA_ACCOUNT_RESUME_ID
  agentEnv[MANAGED_DATA_ACCOUNT_RESUME_ENV] = accountId
  applyManagedDataAccountEnvironment(agentEnv, { launchAgent: 'mistral-vibe' })
  const checkCatalog = async (destination?: string): Promise<void> => {
    const probe = await resolveVibeTerminalCatalogCommand({
      override: commandOverride,
      accountEnv: agentEnv,
      shell: inputs.shell,
      cwd: destination,
      signal
    })
    if (!probe) {
      return
    }
    const { command, env } = probe
    // Relative account homes can themselves select different catalogs in different checkouts.
    const home = env.VIBE_HOME || (process.platform === 'win32' ? env.USERPROFILE : env.HOME)
    if (
      !destination &&
      home &&
      !(process.platform === 'win32' ? isWindowsAbsolutePathLike(home) : isAbsolute(home))
    ) {
      return
    }
    const catalogCwd = destination ?? homedir()

    const envToDelete = Object.keys(process.env).filter((key) => !Object.hasOwn(env, key))
    const models = await runAgentModelCatalogSession(
      () => connectVibeAppServer({ command, cwd: catalogCwd, env, envToDelete, args: [] }, {}),
      async (connection) => {
        if (!destination) {
          // A fresh Vibe process cannot read project settings when no folder is trusted.
          const trust = await connection
            .requestSessionFreeExtension('workspace/trust/folders/list', {})
            .catch(() => null)
          signal?.throwIfAborted()
          if (!isVibeObject(trust) || !Array.isArray(trust.trusted) || trust.trusted.length > 0) {
            return null
          }
        }
        const response = vibeObject(
          await connection.requestSessionFreeExtension('config/read', { cwd: catalogCwd })
        )
        return vibeListedModels(vibeObject(response.config))
      },
      { label: 'Mistral Vibe terminal model', signal }
    )
    if (!models) {
      return
    }
    const selected = model ?? models.find((option) => option.isDefault)?.id
    if (!selected) {
      throw new OrchestrationError(
        'invalid_argument',
        'Select a listed Mistral Vibe model and thinking level.'
      )
    }
    requireListedVibeModel(models, selected, effort)
  }
  await (options.planVibeCatalogCheck
    ? options.planVibeCatalogCheck(checkCatalog, {
        accountId,
        model,
        effort,
        commandOverride,
        shell: inputs.shell
      })
    : checkCatalog(cwd))
  // The account can switch while a new workspace is being created.
  return {
    ...inputs,
    agentEnv: { ...inputs.agentEnv, [MANAGED_DATA_ACCOUNT_RESUME_ENV]: accountId }
  }
}
