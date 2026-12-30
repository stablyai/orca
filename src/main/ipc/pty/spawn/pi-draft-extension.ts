import { detectExplicitPiAgentKindFromCommand } from '#shared/agent-launch/catalog/pi-agent-kind'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  isFreshOmpLaunchCommand,
  withFreshOmpExtension
} from '#shared/agent-launch/startup/omp-fresh-launch'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import { agentHookHostSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'
import { launchTextFilePath, withArgs } from '../../../mcp-servers/terminal/terminal-mcp-delivery'
import { getPiPrefillExtensionSource } from '../../../pi/managed-extensions/prefill-extension-source'

export async function withPiDraftExtension(
  input: PtySpawnLaunchOptionsInput,
  command: string | undefined,
  env: Record<string, string>,
  paneShell: AgentStartupShell,
  settings: AgentStatusHooksSettings
): Promise<string | undefined> {
  const draft = env.ORCA_PI_PREFILL || env.ORCA_OMP_PREFILL
  if (!draft || !command || input.args.connectionId || input.preAdoptedStablePane) {
    return command
  }
  const sequenced = env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  const inner = sequenced ?? command
  const agent = input.args.launchAgent ?? detectExplicitPiAgentKindFromCommand(inner)
  if (agent !== 'pi' && agent !== 'omp') {
    return command
  }
  const key = TUI_AGENT_CONFIG[agent].draftPromptEnvVar
  const wsl = input.codexRuntime === 'wsl' ? { distro: input.expectedWslDistro } : undefined
  if (
    !key ||
    !env[key] ||
    isAgentStatusHooksEnabledForAgent(agentHookHostSettings(settings, !!wsl), agent)
  ) {
    return command
  }

  const source = getPiPrefillExtensionSource(agent)
  const path = await launchTextFilePath({ wsl }, `${agent}-prefill`, 'ts', source).catch(
    (error) => {
      console.warn('[pty] Could not prepare draft extension', error)
      return null
    }
  )
  // Windows setup always evaluates its inner command in PowerShell.
  const shell = sequenced && paneShell === 'cmd' ? 'powershell' : paneShell
  // cmd can expand percent references and delayed variables even inside quotes.
  if (!path || (shell === 'cmd' && /[%!]/.test(path))) {
    return command
  }
  const updated =
    agent === 'omp' && isFreshOmpLaunchCommand(inner)
      ? withFreshOmpExtension(inner, shell, path)
      : withArgs({ command: inner, shell }, [agent], ['--extension', path])
  if (!updated || updated === inner) {
    return command
  }
  if (wsl) {
    addWslEnvKeys(env, [`${key}/u`])
  }
  if (!sequenced) {
    return updated
  }
  env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = updated
  return command
}
