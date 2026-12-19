import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path, { join } from 'node:path'
import type { AgentHookConsentTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  isAgentHookTarget,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { getPluginPath as getAmpPluginPath } from '../../amp/managed-plugin-install-status'
import { getAntigravityHookConfigPath } from '../../antigravity/hook-command'
import { claudeHookService } from '../../claude/hook-service'
import { codebuddyHookService } from '../../codebuddy/hook-service'
import { getRealHomeHooksJsonPath } from '../../codex/hooks/reconciliation/codex-real-home-hooks-json'
import { getConfigPath as getCommandCodeConfigPath } from '../../command-code/hook-service'
import { getConfigPath as getCopilotConfigPath } from '../../copilot/hook-service'
import { getConfigPath as getCursorConfigPath } from '../../cursor/hook-service'
import { getDevinConfigPath } from '../../devin/hook-settings'
import { droidFactoryDir } from '../../droid/droid-factory-dir'
import { getDshConfigPath } from '../../dsh/hook-settings'
import { getConfigPath as getGrokConfigPath } from '../../grok/hook-service'
import { hermesSettingsHome } from '../../hermes/hermes-arguments-profile'
import { getJcodeConfigPath } from '../../jcode/hook-settings'
import { getConfigPath as getKimiConfigPath } from '../../kimi/hook-service'
import { getKiroStandaloneHooksFilePath } from '../../kiro/standalone-hook-settings'
import { getMuseConfigPath } from '../../muse/hook-settings'
import { openClaudeHookService } from '../../openclaude/hook-service'
import { qoderCnHookService, qoderHookService } from '../../qoder/hook-service'
import { qwenCodeHookService } from '../../qwen-code/hook-service'
import { getZCodeConfigPath } from '../../zcode/hook-settings'

type PathApi = Pick<typeof path, 'isAbsolute' | 'relative' | 'sep'>

export function shortenHomePath(
  targetPath: string,
  homeDir = homedir(),
  api: PathApi = path
): string {
  if (!targetPath || !homeDir || !api.isAbsolute(targetPath) || !api.isAbsolute(homeDir)) {
    return targetPath
  }
  const rel = api.relative(homeDir, targetPath)
  if (!rel) {
    return '~'
  }
  return rel === '..' || rel.startsWith(`..${api.sep}`) || api.isAbsolute(rel)
    ? targetPath
    : `~${api.sep}${rel}`
}

async function isExistingDirectoryAsync(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isDirectory()
  } catch {
    return false
  }
}

export async function resolveHermesDisplayHome(
  settings?: AgentLaunchProfileSettings,
  input: {
    env?: NodeJS.ProcessEnv
    homeDir?: string
    platform?: NodeJS.Platform
    directoryExists?: (candidate: string) => Promise<boolean>
  } = {}
): Promise<string> {
  const env = input.env ?? process.env
  const platform = input.platform ?? process.platform
  const api = platform === process.platform ? path : platform === 'win32' ? path.win32 : path.posix
  const explicit = readEnvironmentVariable(env, 'HERMES_HOME', platform)?.trim()
  let base = explicit || api.join(input.homeDir ?? homedir(), '.hermes')
  if (!explicit && platform === 'win32') {
    const raw = readEnvironmentVariable(env, 'LOCALAPPDATA', platform)?.trim()
    if (raw && raw.length <= 32_768 && !raw.includes('\0') && api.isAbsolute(raw)) {
      const appData = api.join(api.resolve(raw), 'hermes')
      const exists = input.directoryExists ?? isExistingDirectoryAsync
      base = !(await exists(appData)) && (await exists(base)) ? base : appData
    }
  }
  return hermesSettingsHome(settings ?? {}, base)
}

const TARGET_PATHS: Record<
  AgentHookTarget,
  (s?: AgentLaunchProfileSettings) => string | Promise<string>
> = {
  claude: () => claudeHookService.getConfigPath(),
  openclaude: () => openClaudeHookService.getConfigPath(),
  codex: () => getRealHomeHooksJsonPath(),
  qoder: () => qoderHookService.getConfigPath(),
  'qoder-cn': () => qoderCnHookService.getConfigPath(),
  'qwen-code': () => qwenCodeHookService.getConfigPath(),
  codebuddy: () => codebuddyHookService.getConfigPath(),
  gemini: () => join(homedir(), '.gemini', 'settings.json'),
  antigravity: () => getAntigravityHookConfigPath(),
  amp: () => getAmpPluginPath(),
  cursor: () => getCursorConfigPath(),
  droid: () => join(droidFactoryDir(), 'settings.json'),
  'command-code': () => getCommandCodeConfigPath(),
  grok: () => getGrokConfigPath(),
  copilot: () => getCopilotConfigPath(),
  hermes: async (s) => join(await resolveHermesDisplayHome(s), 'config.yaml'),
  devin: () => getDevinConfigPath(),
  kimi: () => getKimiConfigPath(),
  muse: () => getMuseConfigPath(),
  zcode: () => getZCodeConfigPath(),
  dsh: () => getDshConfigPath(),
  jcode: () => getJcodeConfigPath(),
  kiro: () => getKiroStandaloneHooksFilePath()
}

export const resolveAgentHookConsentTargetPath = async (
  agent: AgentHookConsentTarget,
  s?: AgentLaunchProfileSettings
): Promise<string> => (isAgentHookTarget(agent) ? await TARGET_PATHS[agent](s) : '')

export const resolveAgentHookConsentDisplayPath = async (
  agent: AgentHookConsentTarget,
  s?: AgentLaunchProfileSettings
): Promise<string> => shortenHomePath(await resolveAgentHookConsentTargetPath(agent, s))
