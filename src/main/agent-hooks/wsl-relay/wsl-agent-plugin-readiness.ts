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
  codexHomePath?: string | null
  launchAgent?: TuiAgent
  launchCommand?: string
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
  const agent = args.launchAgent && normalizeAgentHookWriteTarget(args.launchAgent)
  if (!agent || !isAgentStatusHooksEnabledForAgent(args.settings, agent)) {
    return true
  }
  const distro = args.distro ?? null
  // Ensuring the relay launches wsl.exe; a passive restore must not start a stopped distro.
  if (await blockedWslDistroForExec(distro)) {
    return false
  }
  const manager = args.manager ?? wslHookRelayManager
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      manager
        .ensureForDistro(distro, agent === 'codex' ? args.codexHomePath : undefined, agent)
        .then(() => Boolean(manager.getGuestEndpointFilePath(distro))),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), args.timeoutMs ?? 10_000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}
