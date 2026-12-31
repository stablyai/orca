import { join } from 'node:path'
import { detectExplicitPiAgentKindFromCommand } from '#shared/agent-launch/catalog/pi-agent-kind'
import { TUI_AGENT_CONFIG } from '#shared/agent-launch/catalog/tui-agent-config'
import { inlineAgentDraftFitsPlatform } from '#shared/agent-launch/startup/agent-draft-platform-limit'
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
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { addWslEnvKeys } from '#shared/shell/wsl/wsl-env'
import { agentHookHostSettings } from '../../../agent-hooks/installation/agent-hook-host-settings'
import { withArgs } from '../../../mcp-servers/terminal/terminal-mcp-delivery'
import { wslGuestDrivePath } from '../../../mcp-servers/terminal/terminal-mcp-launch-files'
import { resolveWslDistroName } from '../../../mcp-servers/terminal/terminal-mcp-wsl-servers'
import { getPiPrefillExtensionSource } from '../../../pi/managed-extensions/prefill-extension-source'
import { writePiExtensionFile } from '../../../pi/rpc/launch/pi-extension-file'
import { CMD_EXE_COMMAND_LINE_MAX_CHARS } from '../../../providers/shell-launch/windows/shell-args'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

export async function withPiDraftExtension(
  input: PtySpawnLaunchOptionsInput,
  command: string,
  env: Record<string, string>,
  paneShell: AgentStartupShell,
  settings: AgentStatusHooksSettings
): Promise<string> {
  const sequenced = env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  const inner = sequenced ?? command
  const agent = input.args.launchAgent ?? detectExplicitPiAgentKindFromCommand(inner)
  if (agent !== 'pi' && agent !== 'omp') {
    return command
  }
  const key = TUI_AGENT_CONFIG[agent].draftPromptEnvVar
  const wsl = input.codexRuntime === 'wsl'
  const hooks = agentHookHostSettings(settings, wsl)
  if (!key || !env[key] || isAgentStatusHooksEnabledForAgent(hooks, agent)) {
    return command
  }

  // Windows setup always evaluates its inner command in PowerShell.
  const shell = sequenced && paneShell === 'cmd' ? 'powershell' : paneShell
  const rewrite = (path: string): string =>
    agent === 'omp' && isFreshOmpLaunchCommand(inner)
      ? withFreshOmpExtension(inner, shell, path)
      : (withArgs({ command: inner, shell }, [agent], ['--extension', path]) ?? inner)

  const dir = join(getAppEnvironment().getPath('userData'), 'pi-terminal-draft')
  const file = `${agent}-prefill.ts`
  const hostPath = join(dir, file)
  // Resolving the default distro can start wsl.exe. Skip it for unsupported commands.
  if (wsl && input.expectedWslDistro === null && rewrite(hostPath) === inner) {
    return command
  }
  const extensionPath = wsl
    ? wslGuestDrivePath(await resolveWslDistroName(input.expectedWslDistro), hostPath)
    : hostPath
  // cmd can expand percent references and delayed variables even inside quotes.
  if (!extensionPath || (shell === 'cmd' && /[%!]/.test(extensionPath))) {
    return command
  }
  const updated = rewrite(extensionPath)
  const platform = wsl ? 'linux' : process.platform
  if (
    updated === inner ||
    (shell === 'cmd' && updated.length > CMD_EXE_COMMAND_LINE_MAX_CHARS) ||
    !inlineAgentDraftFitsPlatform({ command: updated, env: { [key]: env[key] }, platform })
  ) {
    return command
  }

  try {
    await writePiExtensionFile(dir, file, getPiPrefillExtensionSource(agent))
  } catch (error) {
    console.warn('[pty] Could not prepare draft extension', error)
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
