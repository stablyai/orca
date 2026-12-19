import { join, resolve } from 'node:path'
import {
  AGENT_HOOK_TARGETS,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { resolveXdgAppConfigDirectory } from '../../../shared/agent-launch/environment/xdg-app-config-directory'
import { hermesProfileRoot } from '../../../shared/agent-launch/startup/hermes-profile'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { AMP_PLUGIN_FILE } from '../../amp/agent-status-plugin-source'
import { readUserClaudeConfigDirAsSet } from '../../claude-accounts/profiles/claude-profile-paths'
import { GROK_SYMLINK_CLEANUP_MARKER_SUFFIX } from '../../grok/grok-hook-symlink-cleanup-marker'
import { HERMES_PLUGIN_NAME } from '../../hermes/hermes-managed-plugin-source'
import { KIRO_STANDALONE_HOOKS_FILE_NAME } from '../../kiro/standalone-hook-settings'
import {
  BASH_LOGIN_FILES,
  FISH_CONFIG_FILE,
  FISH_SNIPPET_DIR,
  ZSH_AFTER_ENV_FILES,
  ZSH_ENV_FILE
} from '../../pty/shell-startup/shell-startup-env'
import { OPENCODE_PLUGIN_ENTRIES } from './local-agent-hook-footprint-markers'
import {
  createStartupHomeChecker,
  validateFootprintAgentDir,
  validateFootprintOmpConfigDir,
  type ScannedVarDirs
} from './local-agent-hook-footprint-startup'
import { PI_EXTENSION_FILES } from './opencode-pi-plugin-hook-files'
import {
  resolvePluginHookDirectoriesFromEnv,
  type PluginHookLocations
} from './plugin-hook-directories'

type DirectoryScanKind = 'profiles' | 'agents' | 'fish'
export type FileProbe = { path: string; presenceOnly: boolean }
export type DirectoryProbe = { path: string; kind: DirectoryScanKind }
type AgentFootprintSpec = {
  homeDir?: string
  xdgApp?: string
  configFiles?: readonly string[]
  orcaNamedFiles?: readonly string[]
  homeEnv?: readonly string[]
  subdirEnv?: readonly string[]
  enumerate?: Exclude<DirectoryScanKind, 'fish'>
}

const SETTINGS = 'settings.json'
export const HERMES_PLUGIN_PATH = `plugins/${HERMES_PLUGIN_NAME}`
const GROK_HOOK = 'hooks/orca-status.json'
const GROK_FILES = [GROK_HOOK, `${GROK_HOOK}${GROK_SYMLINK_CLEANUP_MARKER_SUFFIX}`]
const AGENT_SPECS: Record<AgentHookTarget, AgentFootprintSpec> = {
  claude: { homeDir: '.claude', configFiles: [SETTINGS] },
  openclaude: { homeDir: '.openclaude', configFiles: [SETTINGS] },
  codex: {
    homeDir: '.codex',
    configFiles: ['hooks.json', 'config.toml'],
    orcaNamedFiles: ['orca-agent-status.config.toml'],
    homeEnv: ['CODEX_HOME']
  },
  qoder: {
    homeDir: '.qoder',
    configFiles: [SETTINGS],
    homeEnv: ['QODER_CONFIG_DIR'],
    subdirEnv: ['QODER_CLI_HOME']
  },
  'qoder-cn': {
    homeDir: '.qoder-cn',
    configFiles: [SETTINGS],
    homeEnv: ['QODERCN_CONFIG_DIR'],
    subdirEnv: ['QODERCN_CLI_HOME']
  },
  'qwen-code': {
    homeDir: '.qwen',
    configFiles: [SETTINGS],
    homeEnv: ['QWEN_HOME', 'QWEN_CONFIG_DIR'],
    subdirEnv: ['QWEN_CLI_HOME']
  },
  codebuddy: { homeDir: '.codebuddy', configFiles: [SETTINGS] },
  gemini: { homeDir: '.gemini', configFiles: [SETTINGS] },
  antigravity: {
    homeDir: '.gemini',
    configFiles: ['config/hooks.json', 'antigravity-cli/settings.json']
  },
  amp: { xdgApp: 'amp', orcaNamedFiles: [`plugins/${AMP_PLUGIN_FILE}`] },
  cursor: { homeDir: '.cursor', configFiles: ['hooks.json'] },
  droid: {
    homeDir: '.factory',
    configFiles: [SETTINGS, 'hooks.json', 'hooks/hooks.json'],
    subdirEnv: ['FACTORY_HOME_OVERRIDE']
  },
  'command-code': { homeDir: '.commandcode', configFiles: [SETTINGS] },
  grok: { homeDir: '.grok', orcaNamedFiles: GROK_FILES, homeEnv: ['GROK_HOME'] },
  copilot: { homeDir: '.copilot', orcaNamedFiles: ['hooks/orca.json'], homeEnv: ['COPILOT_HOME'] },
  hermes: {
    homeDir: '.hermes',
    configFiles: ['config.yaml'],
    orcaNamedFiles: [HERMES_PLUGIN_PATH],
    homeEnv: ['HERMES_HOME'],
    enumerate: 'profiles'
  },
  devin: { configFiles: ['config.json'] },
  kimi: { homeDir: '.kimi-code', configFiles: ['config.toml'], homeEnv: ['KIMI_CODE_HOME'] },
  muse: { xdgApp: 'muse', configFiles: [SETTINGS] },
  zcode: { homeDir: '.zcode/cli', configFiles: ['config.json', 'setting.json'] },
  dsh: { homeDir: '.dsh', configFiles: ['cordis.patch.yml'], homeEnv: ['DSH_HOME'] },
  jcode: { homeDir: '.jcode', configFiles: ['config.toml'], homeEnv: ['JCODE_HOME'] },
  kiro: {
    homeDir: '.kiro',
    orcaNamedFiles: [`hooks/${KIRO_STANDALONE_HOOKS_FILE_NAME}`],
    homeEnv: ['KIRO_HOME'],
    enumerate: 'agents'
  }
}
const POSIX_STARTUP_FILES = [ZSH_ENV_FILE, ...ZSH_AFTER_ENV_FILES, ...BASH_LOGIN_FILES]
const envVarsOf = (spec: AgentFootprintSpec) => [...(spec.homeEnv ?? []), ...(spec.subdirEnv ?? [])]
// APPDATA and LOCALAPPDATA are Windows-only and are not scanned for in POSIX startup files.
const AGENT_HOME_ENV_VARS = [
  'CLAUDE_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'PI_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PI_CONFIG_DIR',
  'ZCODE_CLI_SETTINGS_FILE',
  ...Object.values(AGENT_SPECS).flatMap(envVarsOf)
]

const HOME_VAR_GLOBAL_RE = new RegExp(
  `(?<![A-Za-z0-9_])(?:ZDOTDIR|${AGENT_HOME_ENV_VARS.join('|')})(?![A-Za-z0-9_])`,
  'g'
)

export function collectFootprintCandidates(
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  launchSettings?: PluginHookLocations['launchSettings']
) {
  const isWindows = platform === 'win32'
  const getEnv = (name: string) => readEnvironmentVariable(env, name, platform)
  const keyOf = (file: string) => (isWindows ? resolve(file).toLowerCase() : resolve(file))
  const dedupe = (paths: readonly string[]) => [
    ...new Map(paths.map((file) => [keyOf(file), file])).values()
  ]
  const withBackups = (paths: readonly string[], presenceOnly: boolean): FileProbe[] =>
    dedupe(paths.flatMap((file) => (/\.bak$/i.test(file) ? [file] : [file, `${file}.bak`]))).map(
      (path) => ({ path, presenceOnly })
    )
  let hasInvalidOverride = false
  const validateAgentDir = (raw: string | undefined, baseHome: string) =>
    validateFootprintAgentDir(raw, baseHome, isWindows)
  const readOverride = (raw: string | undefined, markInvalid = true): string | undefined => {
    const trimmed = raw?.trim()
    if (!trimmed) {
      return undefined
    }
    const valid = validateAgentDir(raw, home)
    if (valid) {
      return valid
    }
    hasInvalidOverride ||= markInvalid
    return undefined
  }
  const resolveDir = (raw: string | undefined, subdir = ''): string[] => {
    const base = readOverride(raw)
    return base ? [join(base, subdir)] : []
  }

  const xdgHome = readOverride(getEnv('XDG_CONFIG_HOME'))
  const ompDir = getEnv('PI_CONFIG_DIR')?.trim()
  const plugins = resolvePluginHookDirectoriesFromEnv(
    home,
    {
      XDG_CONFIG_HOME: xdgHome,
      PI_CODING_AGENT_DIR: readOverride(getEnv('PI_CODING_AGENT_DIR')),
      PRIME_AGENT_CODING_AGENT_DIR: readOverride(getEnv('PRIME_AGENT_CODING_AGENT_DIR')),
      PI_CONFIG_DIR: ompDir || undefined
    },
    { launchSettings },
    {
      platform,
      validateAgentDir,
      validateOmpConfigDir: validateFootprintOmpConfigDir,
      onInvalid: () => {
        hasInvalidOverride = true
      }
    }
  )

  const xdgEnvs: Record<string, string>[] = xdgHome ? [{}, { XDG_CONFIG_HOME: xdgHome }] : [{}]
  const xdgDirs = (app: string) =>
    xdgEnvs.map((xdg) => resolveXdgAppConfigDirectory(xdg, home, app))
  const baseDirs = (spec: AgentFootprintSpec): string[] => {
    if (spec.xdgApp) {
      return xdgDirs(spec.xdgApp)
    }
    return spec.homeDir ? [join(home, spec.homeDir)] : []
  }
  const claudeConfigDir = readUserClaudeConfigDirAsSet(env, platform)
  const devinDir = join(home, isWindows ? 'AppData/Roaming/devin' : '.config/devin')
  const extraDirs: Partial<Record<AgentHookTarget, string[]>> = {
    claude: resolveDir(claudeConfigDir),
    devin: [devinDir, ...(isWindows ? resolveDir(getEnv('APPDATA'), 'devin') : [])],
    hermes: isWindows ? resolveDir(getEnv('LOCALAPPDATA'), 'hermes') : []
  }
  const skipCodex = readOverride(getEnv('ORCA_CODEX_HOME'), false)
  const skipCodexKey = skipCodex ? keyOf(skipCodex) : ''
  const presencePaths = plugins.piAgentDirs.flatMap((entry) =>
    entry.extensionDirs.flatMap((dir) => PI_EXTENSION_FILES.map((file) => join(dir, file)))
  )
  const zcodeSettingsFiles = resolveDir(getEnv('ZCODE_CLI_SETTINGS_FILE'))
  const configPaths = [...zcodeSettingsFiles]
  const directoryProbes: DirectoryProbe[] = []
  const scannedByVar = isWindows ? null : new Map<string, ScannedVarDirs>()

  for (const target of AGENT_HOOK_TARGETS) {
    const spec = AGENT_SPECS[target]
    const rawDirs = [
      ...baseDirs(spec),
      ...(spec.homeEnv ?? []).flatMap((name) => resolveDir(getEnv(name))),
      ...(spec.subdirEnv ?? []).flatMap((name) => resolveDir(getEnv(name), spec.homeDir ?? '')),
      ...(extraDirs[target] ?? [])
    ]
    const allDirs = target === 'hermes' ? [...rawDirs, ...rawDirs.map(hermesProfileRoot)] : rawDirs
    const scannedDirs = scannedByVar ? new Set<string>() : null
    for (const dir of dedupe(allDirs)) {
      if (target === 'codex' && skipCodexKey && keyOf(dir) === skipCodexKey) {
        continue
      }
      scannedDirs?.add(keyOf(dir))
      presencePaths.push(...(spec.orcaNamedFiles ?? []).map((rel) => join(dir, rel)))
      configPaths.push(...(spec.configFiles ?? []).map((rel) => join(dir, rel)))
      if (spec.enumerate) {
        directoryProbes.push({ path: join(dir, spec.enumerate), kind: spec.enumerate })
      }
    }
    if (scannedByVar && scannedDirs) {
      if (target === 'claude') {
        scannedByVar.set('CLAUDE_CONFIG_DIR', { dirs: scannedDirs })
      }
      for (const name of spec.homeEnv ?? []) {
        scannedByVar.set(name, { dirs: scannedDirs })
      }
      for (const name of spec.subdirEnv ?? []) {
        scannedByVar.set(name, { dirs: scannedDirs, subdir: spec.homeDir ?? '' })
      }
    }
  }
  for (const dir of dedupe([...xdgDirs('opencode'), ...plugins.openCodeConfigDirs])) {
    presencePaths.push(...OPENCODE_PLUGIN_ENTRIES.map((entry) => join(dir, 'plugins', entry)))
    configPaths.push(join(dir, 'tui.json'), join(dir, 'tui.jsonc'))
  }

  const zshDir = !isWindows && readOverride(getEnv('ZDOTDIR'))
  hasInvalidOverride ||= Boolean(zshDir && keyOf(zshDir) !== keyOf(home))
  let hasUncheckedHome = (_text: string): boolean => false
  if (scannedByVar) {
    const scannedPiExtensionDirs = new Set(
      plugins.piAgentDirs.flatMap((entry) => entry.extensionDirs.map(keyOf))
    )
    scannedByVar.set('ZDOTDIR', { dirs: new Set([keyOf(home)]) })
    scannedByVar.set('XDG_CONFIG_HOME', {
      dirs: new Set([join(home, '.config'), ...(xdgHome ? [xdgHome] : [])].map(keyOf))
    })
    scannedByVar.set('PI_CODING_AGENT_DIR', {
      dirs: scannedPiExtensionDirs,
      subdir: 'extensions'
    })
    scannedByVar.set('PRIME_AGENT_CODING_AGENT_DIR', {
      dirs: scannedPiExtensionDirs,
      subdir: 'extensions'
    })
    scannedByVar.set('ZCODE_CLI_SETTINGS_FILE', {
      dirs: new Set(
        [
          join(home, '.zcode/cli', 'config.json'),
          join(home, '.zcode/cli', 'setting.json'),
          ...zcodeSettingsFiles
        ].map(keyOf)
      )
    })
    hasUncheckedHome = createStartupHomeChecker(
      home,
      HOME_VAR_GLOBAL_RE,
      scannedByVar,
      scannedPiExtensionDirs,
      keyOf
    )
  }
  const fishDirs = isWindows ? [] : dedupe(xdgDirs('fish'))
  return {
    fileProbes: [...withBackups(presencePaths, true), ...withBackups(configPaths, false)],
    directoryProbes,
    startupFiles: isWindows
      ? []
      : [
          ...POSIX_STARTUP_FILES.map((file) => ({ path: join(home, file), presenceOnly: false })),
          ...fishDirs.map((dir) => ({ path: join(dir, FISH_CONFIG_FILE), presenceOnly: false }))
        ],
    fishSnippetDirs: fishDirs.map((dir) => join(dir, FISH_SNIPPET_DIR)),
    hasUncheckedHome,
    hasInvalidOverride
  }
}
