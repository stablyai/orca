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
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { GROK_SYMLINK_CLEANUP_MARKER_SUFFIX } from '../../grok/grok-hook-symlink-cleanup-marker'
import { HERMES_PLUGIN_NAME } from '../../hermes/hermes-managed-plugin-source'
import { KIRO_STANDALONE_HOOKS_FILE_NAME } from '../../kiro/standalone-hook-settings'
import {
  BASH_LOGIN_FILES,
  FISH_CONFIG_FILE,
  FISH_SNIPPET_DIR,
  ZSH_AFTER_ENV_FILES,
  parseAssignedValue,
  ZSH_ENV_FILE
} from '../../pty/shell-startup/shell-startup-env'
import { OPENCODE_PLUGIN_ENTRIES } from './local-agent-hook-footprint-markers'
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
const WINDOWS_ABS_RE = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/])/i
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

const HOME_VAR_RE = new RegExp(
  `(?<![A-Za-z0-9_])(?:ZDOTDIR|${AGENT_HOME_ENV_VARS.join('|')})(?![A-Za-z0-9_])`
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
  const readOverride = (raw: string | undefined, markInvalid = true): string | undefined => {
    const trimmed = raw?.trim()
    if (!trimmed) {
      return undefined
    }
    const expanded = raw?.includes('\0') ? '' : expandLeadingHomePath(trimmed, home)
    const valid = isWindows ? WINDOWS_ABS_RE.test(expanded) : expanded.startsWith('/')
    if (expanded && valid) {
      return expanded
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
    () => {
      hasInvalidOverride = true
    }
  )
  hasInvalidOverride ||= Boolean(ompDir && /^[\\/]/.test(ompDir))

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
  const configPaths = resolveDir(getEnv('ZCODE_CLI_SETTINGS_FILE'))
  const directoryProbes: DirectoryProbe[] = []

  for (const target of AGENT_HOOK_TARGETS) {
    const spec = AGENT_SPECS[target]
    const rawDirs = [
      ...baseDirs(spec),
      ...(spec.homeEnv ?? []).flatMap((name) => resolveDir(getEnv(name))),
      ...(spec.subdirEnv ?? []).flatMap((name) => resolveDir(getEnv(name), spec.homeDir ?? '')),
      ...(extraDirs[target] ?? [])
    ]
    const allDirs = target === 'hermes' ? [...rawDirs, ...rawDirs.map(hermesProfileRoot)] : rawDirs
    for (const dir of dedupe(allDirs)) {
      if (target === 'codex' && skipCodexKey && keyOf(dir) === skipCodexKey) {
        continue
      }
      presencePaths.push(...(spec.orcaNamedFiles ?? []).map((rel) => join(dir, rel)))
      configPaths.push(...(spec.configFiles ?? []).map((rel) => join(dir, rel)))
      if (spec.enumerate) {
        directoryProbes.push({ path: join(dir, spec.enumerate), kind: spec.enumerate })
      }
    }
  }
  for (const dir of dedupe([...xdgDirs('opencode'), ...plugins.openCodeConfigDirs])) {
    presencePaths.push(...OPENCODE_PLUGIN_ENTRIES.map((entry) => join(dir, 'plugins', entry)))
    configPaths.push(join(dir, 'tui.json'), join(dir, 'tui.jsonc'))
  }

  const zshDir = !isWindows && readOverride(getEnv('ZDOTDIR'))
  hasInvalidOverride ||= Boolean(zshDir && zshDir !== home)
  const checked = new Map(
    AGENT_HOME_ENV_VARS.map((name) => {
      const raw = name === 'CLAUDE_CONFIG_DIR' ? claudeConfigDir : getEnv(name)
      return [name, raw?.trim() ? expandLeadingHomePath(raw.trim(), home) : undefined]
    })
  )
  checked.set('ZDOTDIR', home)
  const hasUncheckedHome = (text: string): boolean => {
    if (!HOME_VAR_RE.test(text)) {
      return false
    }
    for (const line of text.split('\n')) {
      const match = HOME_VAR_RE.exec(line)
      if (!match) {
        continue
      }
      const name = match[0]
      const expected = checked.get(name)
      if (!expected || HOME_VAR_RE.test(line.slice(match.index + name.length))) {
        return true
      }
      const actual =
        parseAssignedValue(line, name, home, 'parameter') ??
        parseAssignedValue(line, name, home, 'fish-set')
      if (actual !== expected) {
        return true
      }
    }
    return false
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
