import { isAgentHookInstallFailure } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { reportAgentHookFailure } from './agent-hook-failure-sink'
import { errorStatus } from './managed-agent-hook-status-report'
import { placeWindowsHookPostProgram } from './scripts/windows-hook-post-program'
import { codebuddyHookService } from '../../codebuddy/hook-service'
import { qwenCodeHookService } from '../../qwen-code/hook-service'
import { qoderCnHookService, qoderHookService } from '../../qoder/hook-service'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { HookInstallAgent } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { ampHookService } from '../../amp/hook-service'
import { antigravityHookService } from '../../antigravity/hooks/hook-service'
import { claudeHookService } from '../../claude/hook-service'
import { claudeHasPermissionGuardSkip } from '../../claude/cli-capabilities/claude-hook-event-versions'
import { hostSkipsClaudePermissionGuard } from '../../claude/hooks/claude-permission-hook-placement'
import { setClaudeApprovalHookRetired } from '../server/program-status/claude-approval-hook-state'
import { restoreClaudeApprovalState } from '../../claude/hooks/claude-installed-approval'
import { codexHookService } from '../../codex/hooks/installation/hook-service'
import { commandCodeHookService } from '../../command-code/hook-service'
import { copilotHookService } from '../../copilot/hook-service'
import { cursorHookService } from '../../cursor/hook-service'
import { devinHookService } from '../../devin/hook-service'
import { dshHookService } from '../../dsh/hook-service'
import { droidHookService } from '../../droid/hook-service'
import { geminiHookService } from '../../gemini/hook-service'
import { grokHookService } from '../../grok/hook-service'
import { hermesHookService } from '../../hermes/hook-service'
import { jcodeHookService } from '../../jcode/hook-service'
import { kimiHookService } from '../../kimi/hook-service'
import { kiroHookService } from '../../kiro/hook-service'
import { museHookService } from '../../muse/hook-service'
import { openClaudeHookService } from '../../openclaude/hook-service'
import { zcodeHookService } from '../../zcode/hook-service'

export type ManagedAgentHookInstallOptions = {
  /** A resume command can name a profile different from the saved Arguments. */
  hermesProfile?: string | null
  userInitiated?: boolean
  cliVersion?: string
  /** Re-checked by installers that await before writing, so a mid-install disable wins. */
  shouldContinue?: () => boolean
  /** The agents' launch settings, for an agent whose Arguments pick where it runs. */
  launchSettings?: AgentLaunchProfileSettings & Partial<Pick<GlobalSettings, 'agentCmdOverrides'>>
}
export type ManagedAgentHookInstaller = readonly [
  HookInstallAgent,
  (
    options?: ManagedAgentHookInstallOptions
  ) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
]
export type ManagedAgentHookScriptRefreshOptions = {
  /** Whether to resolve the relocated Windows daemon host path when refreshing scripts; defaults to true. */
  resolveWindowsRuntimePath?: boolean
  resumeWindowsGrok?: () => boolean
}
export type ManagedAgentHookScriptRefresher = readonly [
  HookInstallAgent,
  (options?: ManagedAgentHookScriptRefreshOptions) => Promise<void>
]
export type ManagedAgentHookRemover = readonly [
  HookInstallAgent,
  (
    options?: Pick<ManagedAgentHookInstallOptions, 'launchSettings'>
  ) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
]
export type ManagedAgentHookAsyncRemover = readonly [
  HookInstallAgent,
  () => Promise<AgentHookInstallStatus>
]
export type ManagedAgentHookStatusReader = readonly [
  HookInstallAgent,
  (
    settings?: AgentLaunchProfileSettings
  ) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
]

export const MANAGED_AGENT_HOOK_INSTALLERS: readonly ManagedAgentHookInstaller[] = [
  [
    'claude',
    async (options) => {
      const skipsPermissionGuard = await hostSkipsClaudePermissionGuard(options?.launchSettings)
      const supportsSkip = claudeHasPermissionGuardSkip(options?.cliVersion)
      const status = await claudeHookService.install({
        claudeVersion: options?.cliVersion,
        shouldContinue: options?.shouldContinue,
        skipsPermissionGuard
      })
      if (options?.shouldContinue?.() !== false) {
        // A failed version probe can leave a previous retirement in force.
        setClaudeApprovalHookRetired(skipsPermissionGuard && (!options?.cliVersion || supportsSkip))
      }
      return status
    }
  ],
  ['openclaude', () => openClaudeHookService.install()],
  ['codex', () => codexHookService.reconcileHooks()],
  ['gemini', () => geminiHookService.install()],
  ['qoder', () => qoderHookService.install()],
  ['qoder-cn', () => qoderCnHookService.install()],
  ['qwen-code', () => qwenCodeHookService.install()],
  ['codebuddy', () => codebuddyHookService.install()],
  ['antigravity', (options) => antigravityHookService.install(options)],
  ['amp', (options) => ampHookService.install(options)],
  ['cursor', () => cursorHookService.install()],
  ['droid', () => droidHookService.install()],
  ['command-code', () => commandCodeHookService.install()],
  ['grok', (options) => grokHookService.install(options)],
  ['copilot', () => copilotHookService.install()],
  ['hermes', (options) => hermesHookService.install(options)],
  ['devin', () => devinHookService.install()],
  ['kimi', () => kimiHookService.install()],
  ['muse', () => museHookService.install()],
  ['zcode', () => zcodeHookService.install()],
  ['dsh', (options) => dshHookService.install(options)],
  ['jcode', () => jcodeHookService.install()],
  ['kiro', () => kiroHookService.install()]
]

// Refresh shared launchers even after CLI removal; Amp/Hermes manage provider-native plugins separately.
export const MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS: readonly ManagedAgentHookScriptRefresher[] = [
  [
    'claude',
    async () => {
      await claudeHookService.refreshManagedScripts()
      await restoreClaudeApprovalState()
    }
  ],
  ['openclaude', () => openClaudeHookService.refreshManagedScripts()],
  ['codex', () => codexHookService.refreshManagedScripts()],
  ['gemini', () => geminiHookService.refreshManagedScripts()],
  ['qoder', () => qoderHookService.refreshManagedScripts()],
  ['qoder-cn', () => qoderCnHookService.refreshManagedScripts()],
  ['qwen-code', () => qwenCodeHookService.refreshManagedScripts()],
  ['codebuddy', () => codebuddyHookService.refreshManagedScripts()],
  ['antigravity', (options) => antigravityHookService.refreshManagedScripts(options)],
  ['cursor', () => cursorHookService.refreshManagedScripts()],
  ['droid', () => droidHookService.refreshManagedScripts()],
  ['command-code', () => commandCodeHookService.refreshManagedScripts()],
  ['grok', (options) => grokHookService.refreshManagedScripts(options?.resumeWindowsGrok)],
  ['copilot', () => copilotHookService.refreshManagedScripts()],
  ['devin', () => devinHookService.refreshManagedScripts()],
  ['kimi', () => kimiHookService.refreshManagedScripts()],
  ['muse', () => museHookService.refreshManagedScripts()],
  ['zcode', () => zcodeHookService.refreshManagedScripts()],
  ['dsh', () => dshHookService.refreshManagedScripts()],
  ['jcode', () => jcodeHookService.refreshManagedScripts()],
  ['kiro', () => kiroHookService.refreshManagedScripts()]
]

export const MANAGED_AGENT_HOOK_REMOVERS: readonly ManagedAgentHookRemover[] = [
  ['claude', () => claudeHookService.remove()],
  ['openclaude', () => openClaudeHookService.remove()],
  ['codex', () => codexHookService.remove()],
  ['gemini', () => geminiHookService.remove()],
  ['qoder', () => qoderHookService.remove()],
  ['qoder-cn', () => qoderCnHookService.remove()],
  ['qwen-code', () => qwenCodeHookService.remove()],
  ['codebuddy', () => codebuddyHookService.remove()],
  ['antigravity', () => antigravityHookService.remove()],
  ['amp', () => ampHookService.remove()],
  ['cursor', () => cursorHookService.remove()],
  ['droid', () => droidHookService.remove()],
  ['command-code', () => commandCodeHookService.remove()],
  ['grok', () => grokHookService.remove()],
  ['copilot', () => copilotHookService.remove()],
  ['hermes', (options) => hermesHookService.remove(options)],
  ['devin', () => devinHookService.remove()],
  ['kimi', () => kimiHookService.remove()],
  ['muse', () => museHookService.remove()],
  ['zcode', () => zcodeHookService.remove()],
  ['dsh', () => dshHookService.remove()],
  ['jcode', () => jcodeHookService.remove()],
  ['kiro', () => kiroHookService.remove()]
]

export const MANAGED_AGENT_HOOK_ASYNC_REMOVERS: readonly ManagedAgentHookAsyncRemover[] = [
  ['grok', () => grokHookService.removeAsync()]
]

export const MANAGED_AGENT_HOOK_STATUS_READERS: readonly ManagedAgentHookStatusReader[] = [
  ['claude', () => claudeHookService.getStatus()],
  ['openclaude', () => openClaudeHookService.getStatus()],
  ['codex', () => codexHookService.getStatus()],
  ['gemini', () => geminiHookService.getStatus()],
  ['qoder', () => qoderHookService.getStatus()],
  ['qoder-cn', () => qoderCnHookService.getStatus()],
  ['qwen-code', () => qwenCodeHookService.getStatus()],
  ['codebuddy', () => codebuddyHookService.getStatus()],
  ['antigravity', () => antigravityHookService.getStatus()],
  ['amp', () => ampHookService.getStatus()],
  ['cursor', () => cursorHookService.getStatus()],
  ['droid', () => droidHookService.getStatus()],
  ['grok', () => grokHookService.getStatus()],
  ['command-code', () => commandCodeHookService.getStatus()],
  ['copilot', () => copilotHookService.getStatus()],
  ['hermes', (settings) => hermesHookService.getStatus(settings)],
  ['devin', () => devinHookService.getStatus()],
  ['kimi', () => kimiHookService.getStatus()],
  ['muse', () => museHookService.getStatus()],
  ['zcode', () => zcodeHookService.getStatus()],
  ['dsh', () => dshHookService.getStatus()],
  ['jcode', () => jcodeHookService.getStatus()],
  ['kiro', () => kiroHookService.getStatus()]
]

export function ensureMuseManagedHooksForConfigHome(configHome: string): AgentHookInstallStatus {
  return museHookService.ensureInstalledForConfigHome(configHome)
}

export function selectedInstallers(
  agents: readonly AgentHookTarget[]
): readonly ManagedAgentHookInstaller[] {
  const allowed = new Set(agents)
  return MANAGED_AGENT_HOOK_INSTALLERS.filter(([agent]) => allowed.has(agent))
}

const SCRIPT_HOOK_AGENTS = new Set(MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS.map(([agent]) => agent))

export async function runInstaller(
  entry: ManagedAgentHookInstaller,
  onInstallError: ((agent: AgentHookTarget, error: unknown) => void) | undefined,
  options: ManagedAgentHookInstallOptions
): Promise<AgentHookInstallStatus> {
  const [agent, install] = entry
  try {
    const status = await install(options)
    const enabled = options.shouldContinue?.() !== false
    if (isAgentHookInstallFailure(status) && status.failureKind !== 'version' && enabled) {
      reportAgentHookFailure('setup', agent, status)
    } else if (status.state === 'installed' && SCRIPT_HOOK_AGENTS.has(agent) && enabled) {
      void placeWindowsHookPostProgram(() => options.shouldContinue?.() !== false)
    }
    return status
  } catch (error) {
    console.error(`[agent-hooks] Failed to install ${agent} managed hooks:`, error)
    try {
      onInstallError?.(agent, error)
    } catch (telemetryError) {
      console.error('[agent-hooks] Failed to record install-failure telemetry:', telemetryError)
    }
    return errorStatus(agent, error)
  }
}
