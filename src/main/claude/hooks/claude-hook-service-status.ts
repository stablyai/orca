import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { getManagedScript } from './hook-script'

export function getClaudeServiceManagedScript(
  options: { agent: AgentHookTarget; source?: AgentHookSource },
  target: 'local' | 'posix' = 'local'
): string {
  return getManagedScript(target, {
    source: options.source,
    skipWhenDevinImportsClaude: options.agent === 'claude',
    skipWhenGrokImportsClaude: options.agent === 'claude',
    skipWhenCursorImportsClaude: options.agent === 'claude',
    decidesPreToolUse: options.agent === 'claude'
  })
}

export function unparsableClaudeSettings(
  options: { agent: AgentHookTarget; displayName: string },
  configPath: string
): AgentHookInstallStatus {
  return {
    agent: options.agent,
    state: 'error',
    configPath,
    managedHooksPresent: false,
    detail: `Could not parse ${options.displayName} settings.json`
  }
}

export function getClaudeEventHookStatus(
  agent: AgentHookTarget,
  configPath: string,
  missing: readonly string[],
  managedHooksPresent: boolean
): AgentHookInstallStatus {
  if (missing.length === 0) {
    return { agent, configPath, state: 'installed', managedHooksPresent, detail: null }
  }
  if (!managedHooksPresent) {
    return { agent, configPath, state: 'not_installed', managedHooksPresent, detail: null }
  }
  return {
    agent,
    configPath,
    state: 'partial',
    managedHooksPresent,
    detail: `Managed hook missing for events: ${missing.join(', ')}`
  }
}
