import { homedir } from 'node:os'
import path, { join } from 'node:path'
import type { AgentHookConsentTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  PRIMARY_AGENT_DIR_ENV_BY_KIND,
  SOURCE_AGENT_DIR_ENV_BY_KIND,
  type PiAgentKind
} from '../../../shared/agent-launch/catalog/pi-agent-kind'
import {
  resolveTuiAgentLaunchEnv,
  type AgentLaunchProfileSettings
} from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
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
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { getConfigPath as getGrokConfigPath } from '../../grok/hook-service'
import { hermesSettingsHome } from '../../hermes/hermes-arguments-profile'
import { getJcodeConfigPath } from '../../jcode/hook-settings'
import { getConfigPath as getKimiConfigPath } from '../../kimi/hook-service'
import { getKiroStandaloneHooksFilePath } from '../../kiro/standalone-hook-settings'
import { getMuseConfigPath } from '../../muse/hook-settings'
import { openClaudeHookService } from '../../openclaude/hook-service'
import { ORCA_OPENCODE_PLUGIN_FILE } from '../../opencode/status-hooks/overlay-dir-names'
import { ORCA_PI_AGENT_STATUS_EXTENSION_FILE } from '../../pi/managed-extensions/agent-status/agent-status-extension-source'
import { getDefaultPiAgentDir } from '../../pi/managed-extensions/titlebar-extension-service'
import { qoderCnHookService, qoderHookService } from '../../qoder/hook-service'
import { qwenCodeHookService } from '../../qwen-code/hook-service'
import { getZCodeConfigPath } from '../../zcode/hook-settings'
import { ORCA_OPENCODE2_PLUGIN_FILE } from './opencode-pi-plugin-hook-files'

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

function hermesDisplayHome(settings?: AgentLaunchProfileSettings): string {
  const explicit = readEnvironmentVariable(process.env, 'HERMES_HOME')?.trim()
  const appData =
    !explicit && process.platform === 'win32'
      ? readEnvironmentVariable(process.env, 'LOCALAPPDATA')?.trim()
      : ''
  const base =
    explicit ||
    (appData && path.isAbsolute(appData) ? join(appData, 'hermes') : join(homedir(), '.hermes'))
  return hermesSettingsHome(settings ?? {}, base)
}

export function resolveCanonicalOpenCodeConfigDir(
  agent: 'opencode' | 'opencode2',
  settings?: AgentLaunchProfileSettings,
  env: NodeJS.ProcessEnv = process.env,
  homeDir = homedir()
): string {
  const xdg = settings ? resolveTuiAgentLaunchEnv(agent, settings).XDG_CONFIG_HOME : undefined
  return resolveOpenCodeConfigDirectory(xdg ? { ...env, XDG_CONFIG_HOME: xdg } : env, homeDir)
}

export function resolveCanonicalPiAgentDir(
  kind: PiAgentKind,
  settings?: AgentLaunchProfileSettings,
  env: NodeJS.ProcessEnv = process.env,
  homeDir = homedir()
): string {
  const launch = settings ? resolveTuiAgentLaunchEnv(kind, settings) : {}
  const read = (k: string) => {
    const v = (launch[k] ?? env[k])?.trim()
    return v ? expandLeadingHomePath(v, homeDir) : undefined
  }
  const src = read(SOURCE_AGENT_DIR_ENV_BY_KIND[kind])
  if (src) {
    return src
  }
  const pub = read(PRIMARY_AGENT_DIR_ENV_BY_KIND[kind])
  if (
    pub &&
    (kind === 'prime-agent' ||
      (pub !== read('ORCA_PI_CODING_AGENT_DIR') && pub !== read('ORCA_OMP_CODING_AGENT_DIR')))
  ) {
    return pub
  }
  return getDefaultPiAgentDir(
    kind,
    kind === 'omp' ? (launch.PI_CONFIG_DIR ?? env.PI_CONFIG_DIR) : undefined
  )
}

const TARGET_PATHS: Record<AgentHookConsentTarget, (s?: AgentLaunchProfileSettings) => string> = {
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
  hermes: (s) => join(hermesDisplayHome(s), 'config.yaml'),
  devin: () => getDevinConfigPath(),
  kimi: () => getKimiConfigPath(),
  muse: () => getMuseConfigPath(),
  zcode: () => getZCodeConfigPath(),
  dsh: () => getDshConfigPath(),
  jcode: () => getJcodeConfigPath(),
  kiro: () => getKiroStandaloneHooksFilePath(),
  opencode: (s) =>
    join(resolveCanonicalOpenCodeConfigDir('opencode', s), 'plugins', ORCA_OPENCODE_PLUGIN_FILE),
  opencode2: (s) =>
    join(resolveCanonicalOpenCodeConfigDir('opencode2', s), 'plugins', ORCA_OPENCODE2_PLUGIN_FILE),
  pi: (s) =>
    join(resolveCanonicalPiAgentDir('pi', s), 'extensions', ORCA_PI_AGENT_STATUS_EXTENSION_FILE),
  omp: (s) =>
    join(resolveCanonicalPiAgentDir('omp', s), 'extensions', ORCA_PI_AGENT_STATUS_EXTENSION_FILE),
  'prime-agent': (s) =>
    join(
      resolveCanonicalPiAgentDir('prime-agent', s),
      'extensions',
      ORCA_PI_AGENT_STATUS_EXTENSION_FILE
    )
}

export const resolveAgentHookConsentTargetPath = (
  agent: AgentHookConsentTarget,
  s?: AgentLaunchProfileSettings
) => TARGET_PATHS[agent](s)

export const resolveAgentHookConsentDisplayPath = (
  agent: AgentHookConsentTarget,
  s?: AgentLaunchProfileSettings
) => shortenHomePath(TARGET_PATHS[agent](s))
