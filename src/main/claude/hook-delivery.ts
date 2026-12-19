import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { listClaudeProfileHomesAsync } from '../claude-accounts/profiles/claude-profile-homes'
import { readFile } from 'node:fs/promises'
import { parseHooksJsonText } from '../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJsonAsync } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { isClaudeSideloadingRefused } from './configuration/claude-sideload-policy'
import { claudeHookService } from './hook-service'
import { claudeHookPluginSettled } from './hooks/claude-hook-plugin'
import { serializeClaudeSettings, withoutManagedHooks } from './hooks/claude-settings-text'
import {
  CLAUDE_HOOK_SETTINGS,
  getConfigPath,
  getManagedScriptFileName
} from './hooks/hook-settings'

// A profile home aliasing the default home shares its policy, so this strip matches the default install.
async function removeProfileSettingsHooks(configDir: string): Promise<void> {
  const configPath = getConfigPath(CLAUDE_HOOK_SETTINGS, configDir)
  const raw = await readFile(configPath, 'utf8').catch(() => null)
  const config = raw === null ? null : parseHooksJsonText(raw)
  if (!config) {
    return
  }
  const next = withoutManagedHooks(config, getManagedScriptFileName(CLAUDE_HOOK_SETTINGS))
  if (next !== config) {
    const serialized = serializeClaudeSettings(raw, config, next)
    await writeHooksJsonAsync(configPath, next, { serialized, expectedRaw: raw })
  }
}

/** Profile setup writes hooks once, so entries from before the plugin would run beside it. */
async function removeProfileSettingsHooksWherePluginsLoad(): Promise<void> {
  const profiles = await listClaudeProfileHomesAsync(getAppEnvironment().getPath('userData'))
  for (const configDir of profiles) {
    if (await isClaudeSideloadingRefused({ configDir })) {
      continue
    }
    try {
      await removeProfileSettingsHooks(configDir)
    } catch (error) {
      console.warn('[agent-hooks] Claude profile hook migration failed', error)
    }
  }
}

/** Panes hand Claude Orca's hooks as a plugin; settings.json carries them only where managed policy refuses plugin folders. */
export async function installClaudeHooks(
  options: { claudeVersion?: string; shouldContinue?: () => boolean } = {}
): Promise<AgentHookInstallStatus> {
  const target = {
    claudeVersion: options.claudeVersion,
    settingsHooks: await isClaudeSideloadingRefused()
  }
  if (options.shouldContinue && !options.shouldContinue()) {
    return claudeHookService.getStatus(target)
  }
  const status = claudeHookService.install(target)
  if (target.settingsHooks || status.state === 'error') {
    return status
  }
  await removeProfileSettingsHooksWherePluginsLoad()
  await claudeHookPluginSettled()
  return claudeHookService.getStatus(target)
}

export async function getClaudeHookStatus(): Promise<AgentHookInstallStatus> {
  return claudeHookService.getStatus({ settingsHooks: await isClaudeSideloadingRefused() })
}
