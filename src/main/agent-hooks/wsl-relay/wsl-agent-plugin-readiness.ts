import { normalizeAgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { ClaudeAgentViewSettings } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { wslHookRelayManager, type WslHookRelayManager } from './wsl-hook-relay-manager'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'

export async function awaitExplicitAgentPluginGuestReadiness(args: {
  isWsl: boolean
  distro: string | null | undefined
  claudeProfileHome?: string
  hermesProfile?: string | null
  codexHomePin?: string | null
  codexHomePath?: string | null
  installedCodexHome?: string
  launchAgent?: TuiAgent
  isCurrent?: () => boolean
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
  if (!args.launchAgent || !isAgentStatusHooksEnabledForAgent(args.settings, args.launchAgent)) {
    return true
  }
  const agent = normalizeAgentHookWriteTarget(args.launchAgent)
  if (!agent) {
    return true
  }
  const claude = agent === 'claude' && args.settings?.claudeSubagentNavigationEnabled !== false
  // Only plugins that need a guest path in the initial PTY environment get the longer wait.
  const needsPluginPath = claude || ['pi', 'omp', 'opencode', 'opencode2'].includes(agent)
  const distro = args.distro ?? null
  // Ensuring the relay launches wsl.exe; a passive restore must not start a stopped distro.
  if (
    args.isCurrent?.() === false ||
    (await blockedWslDistroForExec(distro)) ||
    args.isCurrent?.() === false
  ) {
    return false
  }
  const manager = args.manager ?? wslHookRelayManager
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      manager
        .ensureForDistro(distro, {
          agent,
          ...(agent === 'hermes' && { hermesProfile: args.hermesProfile }),
          ...(agent === 'claude' &&
            args.claudeProfileHome && { claudeProfileHome: args.claudeProfileHome }),
          ...(agent === 'codex' &&
            (args.codexHomePin !== undefined
              ? { codexHomePin: args.codexHomePin }
              : {
                  codexHomePath: args.codexHomePath,
                  codexHooksPrepared:
                    !!args.installedCodexHome && args.installedCodexHome === args.codexHomePath
                }))
        })
        .then(() =>
          Boolean(
            manager.getGuestEndpointFilePath(distro) &&
            (claude
              ? manager.getClaudeAgentView?.(distro)
              : agent === 'pi' || agent === 'omp'
                ? manager.getGuestAgentPath(distro, agent)
                : true)
          )
        ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(
          () => resolve(false),
          args.timeoutMs ?? (needsPluginPath ? 10_000 : 3_000)
        )
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
