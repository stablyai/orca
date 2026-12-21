import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { ClaudeManagedHookPlan } from './claude-managed-hook-events'
import {
  CLAUDE_HOOK_SETTINGS,
  getConfigPath,
  type ClaudeCompatibleHookSettings
} from './hook-settings'

export type ClaudeHookServiceOptions = {
  agent: AgentHookInstallStatus['agent']
  displayName: string
  settings: ClaudeCompatibleHookSettings
  source?: AgentHookSource
  hookPlan?: ClaudeManagedHookPlan
}

export type ClaudeHookInstallOptions = {
  claudeVersion?: string
  spoolClaudeToolEvents?: boolean
}

export type ClaudeHookTargetOptions = ClaudeHookInstallOptions & {
  shouldContinue?: () => boolean
  configDir?: string
}

export const DEFAULT_CLAUDE_HOOK_SERVICE_OPTIONS: ClaudeHookServiceOptions = {
  agent: 'claude',
  displayName: 'Claude',
  settings: CLAUDE_HOOK_SETTINGS
}

function sameFile(left: string, right: string): boolean {
  if (resolve(left) === resolve(right)) {
    return true
  }
  try {
    // Compare file identity to catch symlinks and case aliases.
    const leftStats = statSync(left, { bigint: true })
    const rightStats = statSync(right, { bigint: true })
    return leftStats.dev === rightStats.dev && leftStats.ino === rightStats.ino
  } catch (error) {
    // Treat uncertain filesystem errors as aliases to avoid editing default-home hooks.
    return !isDefinitiveAbsence(error)
  }
}

export function refuseProfileAtDefaultHome(
  service: { agent: AgentHookInstallStatus['agent']; settings: ClaudeCompatibleHookSettings },
  configDir: string | undefined
): AgentHookInstallStatus | null {
  if (configDir === undefined) {
    return null
  }
  const configPath = getConfigPath(service.settings, configDir)
  const defaultSettings = new Set([
    getConfigPath(service.settings),
    getConfigPath(service.settings, join(homedir(), service.settings.configDirName))
  ])
  if (
    [...defaultSettings].every(
      (path) => !sameFile(configDir, dirname(path)) && !sameFile(configPath, path)
    )
  ) {
    return null
  }
  return {
    agent: service.agent,
    state: 'error',
    configPath,
    managedHooksPresent: false,
    detail: 'Profile settings resolve to the default home'
  }
}
