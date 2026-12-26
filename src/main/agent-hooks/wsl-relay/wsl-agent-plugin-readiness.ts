import { getAgentLaunchExecutableName } from '../../../shared/agent-launch/startup/agent-command-line-intent'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { ClaudeAgentViewSettings } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import {
  detectExplicitPiAgentKindFromCommand,
  isPiCompatibleAgentType,
  type PiAgentKind
} from '../../../shared/agent-launch/catalog/pi-agent-kind'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { wslHookRelayManager, type WslHookRelayManager } from './wsl-hook-relay-manager'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'

export async function awaitExplicitAgentPluginGuestReadiness(args: {
  isWsl: boolean
  distro: string | null | undefined
  codexHomePath?: string | null
  launchAgent?: TuiAgent
  launchCommand?: string
  launchEnv?: Record<string, string>
  launchSignal?: AbortSignal
  settings?: AgentStatusHooksSettings & ClaudeAgentViewSettings
  timeoutMs?: number
  manager?: Pick<
    WslHookRelayManager,
    'ensureForDistro' | 'getGuestEndpointFilePath' | 'getGuestAgentPath'
  > &
    Partial<Pick<WslHookRelayManager, 'getClaudeAgentView'>>
}): Promise<boolean> {
  if (!args.isWsl) {
    return true
  }
  const kind: PiAgentKind | null = isPiCompatibleAgentType(args.launchAgent)
    ? args.launchAgent
    : detectExplicitPiAgentKindFromCommand(args.launchCommand)
  const claude =
    args.settings?.claudeSubagentNavigationEnabled !== false &&
    isAgentStatusHooksEnabledForAgent(args.settings, 'claude') &&
    (args.launchAgent === 'claude' ||
      (!args.launchAgent && getAgentLaunchExecutableName(args.launchCommand) === 'claude'))
  const polytoken =
    args.launchAgent === 'polytoken' &&
    Boolean(args.launchSignal) &&
    isAgentStatusHooksEnabledForAgent(args.settings, 'polytoken')
  if (kind !== 'pi' && kind !== 'omp' && !claude && !polytoken) {
    return true
  }
  const distro = args.distro ?? null
  // Ensuring the relay launches wsl.exe; a passive restore must not start a stopped distro.
  if (await blockedWslDistroForExec(distro)) {
    return false
  }
  const manager = args.manager ?? wslHookRelayManager
  let enrolled = false
  const launch =
    polytoken && args.launchSignal
      ? {
          signal: args.launchSignal,
          command: args.launchCommand,
          env: args.launchEnv,
          onEnrolled: () => {
            enrolled = true
          }
        }
      : kind === 'pi' || kind === 'omp'
        ? kind
        : undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      manager.ensureForDistro(distro, args.codexHomePath, launch).then(() => {
        if (!manager.getGuestEndpointFilePath(distro)) {
          return false
        }
        if (polytoken) {
          if (args.launchSignal?.aborted) {
            return false
          }
          if (!enrolled) {
            console.warn(
              '[agent-hooks] WSL relay connected but Polytoken status and resume are unavailable for this launch. Check hook setup and relaunch.'
            )
          }
          return enrolled
        }
        return Boolean(
          claude
            ? manager.getClaudeAgentView?.(distro)
            : (kind === 'pi' || kind === 'omp') && manager.getGuestAgentPath(distro, kind)
        )
      }),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), args.timeoutMs ?? 10_000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
