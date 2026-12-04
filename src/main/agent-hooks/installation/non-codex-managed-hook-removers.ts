import { codebuddyHookService } from '../../codebuddy/hook-service'
import { qwenCodeHookService } from '../../qwen-code/hook-service'
import { qoderCnHookService, qoderHookService } from '../../qoder/hook-service'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { HookInstallAgent } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import { ampHookService } from '../../amp/hook-service'
import { antigravityHookService } from '../../antigravity/hook-service'
import { claudeHookService } from '../../claude/hook-service'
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

export type ManagedAgentHookRemover = readonly [
  HookInstallAgent,
  () => AgentHookInstallStatus | Promise<AgentHookInstallStatus>
]
export type ManagedAgentHookStatusReader = readonly [HookInstallAgent, () => AgentHookInstallStatus]

export const NON_CODEX_MANAGED_HOOK_REMOVERS: readonly ManagedAgentHookRemover[] = [
  ['claude', () => claudeHookService.remove()],
  ['openclaude', () => openClaudeHookService.remove()],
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
  ['hermes', () => hermesHookService.remove()],
  ['devin', () => devinHookService.remove()],
  ['kimi', () => kimiHookService.remove()],
  ['muse', () => museHookService.remove()],
  ['zcode', () => zcodeHookService.remove()],
  ['dsh', () => dshHookService.remove()],
  ['jcode', () => jcodeHookService.remove()],
  ['kiro', () => kiroHookService.remove()]
]

export const NON_CODEX_MANAGED_HOOK_STATUS_READERS: readonly ManagedAgentHookStatusReader[] = [
  ['claude', () => claudeHookService.getStatus()],
  ['openclaude', () => openClaudeHookService.getStatus()],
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
  ['hermes', () => hermesHookService.getStatus()],
  ['devin', () => devinHookService.getStatus()],
  ['kimi', () => kimiHookService.getStatus()],
  ['muse', () => museHookService.getStatus()],
  ['zcode', () => zcodeHookService.getStatus()],
  ['dsh', () => dshHookService.getStatus()],
  ['jcode', () => jcodeHookService.getStatus()],
  ['kiro', () => kiroHookService.getStatus()]
]
