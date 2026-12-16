import { dirname, join } from 'node:path'
import {
  getAgentHookConfigPaths,
  type AgentHookInstallStatus
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { CLAUDE_AGENT_VIEW_PLUGIN } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getAntigravityTuiRemovalPaths } from '../../antigravity/tui-state-settings'
import { markerName } from '../../claude/agent-view/agent-view-binding-plan'
import { getClaudeHookPluginDir } from '../../claude/hooks/claude-hook-plugin'
import { getStatusLineInstallMarkerPath } from '../../claude/hooks/hook-settings'
import { listClaudeProfileHomesAsync } from '../../claude-accounts/profiles/claude-profile-homes'
import { resolveOrcaManagedCodexHomePath } from '../../codex/configuration/homes/codex-home-paths'
import {
  getSystemCodexConfigTomlPath,
  getSystemConfigPath
} from '../../codex/hooks/definitions/codex-hook-definition'
import { getLegacyCodexProfileTomlPath } from '../../codex/hooks/reconciliation/codex-hook-legacy-cleanup'
import { getDshManagedHooksPath } from '../../dsh/hook-settings'
import { getKiroStandaloneHooksFilePath } from '../../kiro/standalone-hook-settings'
import { getMuseManagedHooksPath } from '../../muse/hook-settings'
import { existingHookTarget } from './hook-removal-paths'

// Include auxiliary files the remover can touch outside the primary configuration directory.
async function removalFiles(status: AgentHookInstallStatus) {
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
      const standalone = getKiroStandaloneHooksFilePath()
      if (configs.includes(standalone)) {
        entries.push(standalone)
      }
      break
    }
    case 'antigravity': {
      const { settingsPath, markerPath } = getAntigravityTuiRemovalPaths()
      entries.push(settingsPath, markerPath)
      break
    }
    case 'claude': {
      const data = getAppEnvironment().getPath('userData')
      entries.push(getStatusLineInstallMarkerPath(), getClaudeHookPluginDir(data))
      for (const home of [
        dirname(status.configPath),
        ...(await listClaudeProfileHomesAsync(data))
      ]) {
        const marker = join(home, markerName)
        configs.push(join(home, 'keybindings.json'), marker)
        entries.push(marker, `${marker}.bak`, join(home, 'skills', CLAUDE_AGENT_VIEW_PLUGIN))
      }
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
      entries.push(getLegacyCodexProfileTomlPath())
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

export async function managedHookRemovalPaths(status: AgentHookInstallStatus): Promise<string[]> {
  // Hermes already inventories canonical targets, including a possibly absent config.yaml.
  if (status.agent === 'hermes') {
    return getAgentHookConfigPaths(status)
  }
  const { configs, entries } = await removalFiles(status)
  const targets = await Promise.all([
    ...configs.map((path) => existingHookTarget(path, 'config')),
    ...entries.map((path) => existingHookTarget(path, 'entry'))
  ])
  return [...new Set(targets.filter((target) => target !== null))]
}
