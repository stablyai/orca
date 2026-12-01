import {
  detectExplicitPiAgentKindFromCommand,
  isPiCompatibleAgentType
} from '../../../../shared/agent-launch/catalog/pi-agent-kind'
import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { selectOpenCodeHookAgent } from '../../../../shared/agent-launch/startup/opencode-launch-command'
import { resolveSetupAgentSequenceLaunchCommand } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { warmSessionShellStartupEnvVarsAsync } from '../../../pty/shell-startup/shell-startup-env-async'
import type { BuildPtyHostEnvOptions } from './types'

const ALWAYS_READ_SESSION_ENV_VARS = ['PI_CODING_AGENT_DIR', 'OPENCODE_CONFIG_DIR'] as const

type WarmPtyHostEnvOptions = Pick<
  BuildPtyHostEnvOptions,
  | 'launchAgent'
  | 'launchCommand'
  | 'agentStatusHooksEnabled'
  | 'disabledTuiAgents'
  | 'isWsl'
  | 'shellPath'
  | 'agentsOnPath'
>

export async function warmPtyHostEnvStartupCache(
  baseEnv: Record<string, string>,
  opts: WarmPtyHostEnvOptions
): Promise<void> {
  const launchCommandHint = resolveSetupAgentSequenceLaunchCommand(baseEnv, opts.launchCommand)
  const explicitPiAgentKind = isPiCompatibleAgentType(opts.launchAgent)
    ? opts.launchAgent
    : opts.launchAgent === undefined
      ? detectExplicitPiAgentKindFromCommand(launchCommandHint)
      : null
  const sessionVars: string[] = [...ALWAYS_READ_SESSION_ENV_VARS]
  if (explicitPiAgentKind === 'prime-agent') {
    sessionVars.push('PRIME_AGENT_CODING_AGENT_DIR')
  }

  const openCodeAgent =
    !opts.isWsl &&
    selectOpenCodeHookAgent(
      opts.launchAgent,
      launchCommandHint,
      (candidate) =>
        opts.agentStatusHooksEnabled && isTuiAgentEnabled(candidate, opts.disabledTuiAgents),
      (candidate) => opts.agentsOnPath?.has(candidate) === true
    )

  if (!openCodeAgent) {
    await warmSessionShellStartupEnvVarsAsync(sessionVars, baseEnv)
    return
  }

  const defaultShell = baseEnv.SHELL ?? process.env.SHELL
  if (opts.shellPath && opts.shellPath !== defaultShell) {
    await Promise.all([
      warmSessionShellStartupEnvVarsAsync(sessionVars, baseEnv),
      warmSessionShellStartupEnvVarsAsync(['XDG_CONFIG_HOME'], baseEnv, opts.shellPath)
    ])
    return
  }
  await warmSessionShellStartupEnvVarsAsync([...sessionVars, 'XDG_CONFIG_HOME'], baseEnv)
}
