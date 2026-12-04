import { codebuddyHookService } from '../../codebuddy/hook-service'
import { qwenCodeHookService } from '../../qwen-code/hook-service'
import { qoderCnHookService, qoderHookService } from '../../qoder/hook-service'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { HookInstallAgent } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import { ampHookService } from '../../amp/hook-service'
import { antigravityHookService } from '../../antigravity/hook-service'
import { claudeHookService } from '../../claude/hook-service'
import { codexHookService } from '../../codex/hooks/installation/hook-service'
import { commandCodeHookService } from '../../command-code/hook-service'
import { copilotHookService } from '../../copilot/hook-service'
import { cursorHookService } from '../../cursor/hook-service'
import { devinHookService } from '../../devin/hook-service'
import { dshHookService } from '../../dsh/hook-service'
import { droidHookService } from '../../droid/hook-service'
import { grokHookService } from '../../grok/hook-service'
import { hermesHookService } from '../../hermes/hook-service'
import { jcodeHookService } from '../../jcode/hook-service'
import { kimiHookService } from '../../kimi/hook-service'
import { kiroHookService } from '../../kiro/hook-service'
import { museHookService } from '../../muse/hook-service'
import { openClaudeHookService } from '../../openclaude/hook-service'
import { zcodeHookService } from '../../zcode/hook-service'

import {
  NON_CODEX_MANAGED_HOOK_REMOVERS,
  NON_CODEX_MANAGED_HOOK_STATUS_READERS,
  type ManagedAgentHookRemover,
  type ManagedAgentHookStatusReader
} from './non-codex-managed-hook-removers'

export type ManagedAgentHookInstallOptions = {
  userInitiated?: boolean
  cliVersion?: string
  /** Re-checked by installers that await before writing, so a mid-install disable wins. */
  shouldContinue?: () => boolean
}
export type ManagedAgentHookInstaller = readonly [
  HookInstallAgent,
  (
    options?: ManagedAgentHookInstallOptions
  ) => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
]
export type ManagedAgentHookScriptRefresher = readonly [HookInstallAgent, () => Promise<void>]
export type ManagedAgentHookAsyncRemover = readonly [
  HookInstallAgent,
  () => Promise<AgentHookInstallStatus>
]
export const MANAGED_AGENT_HOOK_INSTALLERS: readonly ManagedAgentHookInstaller[] = [
  ['claude', (options) => claudeHookService.install({ claudeVersion: options?.cliVersion })],
  ['openclaude', () => openClaudeHookService.install()],
  ['codex', () => codexHookService.reconcileHooks()],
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
  ['hermes', () => hermesHookService.install()],
  ['devin', () => devinHookService.install()],
  ['kimi', () => kimiHookService.install()],
  ['muse', () => museHookService.install()],
  ['zcode', () => zcodeHookService.install()],
  ['dsh', () => dshHookService.install()],
  ['jcode', () => jcodeHookService.install()],
  ['kiro', () => kiroHookService.install()]
]

// Refresh shared launchers even after CLI removal; Amp/Hermes manage provider-native plugins separately.
export const MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS: readonly ManagedAgentHookScriptRefresher[] = [
  ['claude', () => claudeHookService.refreshManagedScripts()],
  ['openclaude', () => openClaudeHookService.refreshManagedScripts()],
  ['codex', () => codexHookService.refreshManagedScripts()],
  ['qoder', () => qoderHookService.refreshManagedScripts()],
  ['qoder-cn', () => qoderCnHookService.refreshManagedScripts()],
  ['qwen-code', () => qwenCodeHookService.refreshManagedScripts()],
  ['codebuddy', () => codebuddyHookService.refreshManagedScripts()],
  ['antigravity', () => antigravityHookService.refreshManagedScripts()],
  ['cursor', () => cursorHookService.refreshManagedScripts()],
  ['droid', () => droidHookService.refreshManagedScripts()],
  ['command-code', () => commandCodeHookService.refreshManagedScripts()],
  ['grok', () => grokHookService.refreshManagedScripts()],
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
  ...NON_CODEX_MANAGED_HOOK_REMOVERS.slice(0, 2),
  ['codex', () => codexHookService.remove()],
  ...NON_CODEX_MANAGED_HOOK_REMOVERS.slice(2)
]

export const MANAGED_AGENT_HOOK_ASYNC_REMOVERS: readonly ManagedAgentHookAsyncRemover[] = [
  ['grok', () => grokHookService.removeAsync()]
]

export const MANAGED_AGENT_HOOK_STATUS_READERS: readonly ManagedAgentHookStatusReader[] = [
  ...NON_CODEX_MANAGED_HOOK_STATUS_READERS.slice(0, 2),
  ['codex', () => codexHookService.getStatus()],
  ...NON_CODEX_MANAGED_HOOK_STATUS_READERS.slice(2)
]
