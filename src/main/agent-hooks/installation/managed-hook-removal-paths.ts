import { dirname, join } from 'node:path'
import {
  getAgentHookConfigPaths,
  type AgentHookInstallStatus
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getAntigravityTuiRemovalPaths } from '../../antigravity/tui-state-settings'
import { getClaudeAgentViewService } from '../../claude/agent-view/agent-view-service'
import { agentViewRemovalPaths } from '../../claude/agent-view/agent-view-uninstall'
import { getClaudeHookPluginDir } from '../../claude/hooks/claude-hook-plugin'
import { getConfigPath, getStatusLineInstallMarkerPath } from '../../claude/hooks/hook-settings'
import { resolveOrcaManagedCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import {
  getSystemCodexConfigTomlPath,
  getSystemConfigPath
} from '../../codex/hooks/definitions/codex-hook-definition'
import { getLegacyCodexProfileTomlPath } from '../../codex/hooks/reconciliation/codex-hook-legacy-cleanup'
import { getDshManagedHooksPath } from '../../dsh/hook-settings'
import { getKiroStandaloneHooksFilePath } from '../../kiro/standalone-hook-settings'
import { getMuseManagedHooksPath } from '../../muse/hook-settings'
import { existingHookTarget, withRollingBackup } from './hook-removal-paths'

export async function claudeAgentViewHomes(
  settings: AgentLaunchProfileSettings = {},
  configPath = getConfigPath()
) {
  const homes = await getClaudeAgentViewService().disableHomes(settings)
  homes.add(dirname(configPath))
  return homes
}

export async function claudeAgentViewPaths(homes: Set<string>) {
  return (await Promise.all([...homes].map(agentViewRemovalPaths))).flat()
}

// Include auxiliary files the remover can touch outside the primary configuration directory.
function removalFiles(status: AgentHookInstallStatus) {
  const configs = getAgentHookConfigPaths(status)
  const entries: string[] = []
  switch (status.agent) {
    case 'amp':
    case 'kimi':
      return { configs: [], entries: configs }
    case 'dsh':
      entries.push(getDshManagedHooksPath())
      break
    case 'muse':
      entries.push(getMuseManagedHooksPath())
      break
    case 'kiro': {
      // Kiro lists its agents directory first. Only the subsequent files are rewritten.
      configs.shift()
      const standalone = getKiroStandaloneHooksFilePath()
      if (configs.includes(standalone)) {
        entries.push(standalone)
      }
      break
    }
    case 'antigravity': {
      const { settingsPath, markerPath } = getAntigravityTuiRemovalPaths()
      configs.push(settingsPath)
      entries.push(settingsPath, markerPath)
      break
    }
    case 'claude': {
      const data = getAppEnvironment().getPath('userData')
      entries.push(getStatusLineInstallMarkerPath(), getClaudeHookPluginDir(data))
      break
    }
    case 'codex': {
      const runtime = resolveOrcaManagedCodexHomePath()
      configs.push(
        join(runtime, 'hooks.json'),
        join(runtime, 'config.toml'),
        getSystemConfigPath(),
        getSystemCodexConfigTomlPath()
      )
      const profile = getLegacyCodexProfileTomlPath()
      configs.push(profile)
      entries.push(profile)
      break
    }
    case 'codebuddy':
    case 'command-code':
    case 'copilot':
    case 'cursor':
    case 'devin':
    case 'droid':
    case 'gemini':
    case 'grok':
    case 'hermes':
    case 'jcode':
    case 'openclaude':
    case 'qoder':
    case 'qoder-cn':
    case 'qwen-code':
    case 'zcode':
      break
  }
  return { configs, entries }
}

export async function managedHookRemovalPaths(
  status: AgentHookInstallStatus,
  settings?: AgentLaunchProfileSettings
): Promise<string[]> {
  // Hermes already inventories canonical targets, including a possibly absent config.yaml.
  if (status.agent === 'hermes') {
    return getAgentHookConfigPaths(status)
  }
  const viewPaths =
    status.agent === 'claude'
      ? await claudeAgentViewPaths(
          await claudeAgentViewHomes(settings, status.configPath || undefined)
        )
      : []
  if (status.agent === 'claude' && !status.managedHooksPresent && !viewPaths.length) {
    return []
  }
  const { configs, entries } = removalFiles(status)
  const targets = await Promise.all([
    ...configs.map(async (path) => {
      const target = await existingHookTarget(path, 'config')
      return target ? withRollingBackup(target) : []
    }),
    ...entries.map(async (path) => {
      const target = await existingHookTarget(path, 'entry')
      if (!target) {
        return []
      }
      return status.agent === 'kimi' ? withRollingBackup(target) : [target]
    })
  ])
  return [...new Set([...targets.flat(), ...viewPaths])]
}
