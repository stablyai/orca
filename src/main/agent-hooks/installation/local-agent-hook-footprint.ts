import { lstat, opendir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  AGENT_HOOK_TARGETS,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { ORCA_SCRUB_SAFE_PANE_ENV } from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { resolveXdgAppConfigDirectory } from '../../../shared/agent-launch/environment/xdg-app-config-directory'
import { openCodeTuiPluginDirName } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { hermesProfileRoot } from '../../../shared/agent-launch/startup/hermes-profile'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { resolveAbsoluteDirOverride } from '../../../shared/file-access/absolute-dir-override'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { AMP_PLUGIN_FILE } from '../../amp/agent-status-plugin-source'
import { ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES } from '../../antigravity/hook-events'
import { ANTIGRAVITY_TUI_STATE_SCRIPT_NAMES } from '../../antigravity/tui-state-settings'
import { readUserClaudeConfigDirAsSet } from '../../claude-accounts/profiles/claude-profile-paths'
import {
  CURSOR_HOOK_RESPONSE_ENV,
  CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME
} from '../../cursor/hook-script'
import { DSH_HOOK_MARKERS } from '../../dsh/dsh-home-patch'
import { DSH_MANAGED_HOOKS_FILE_NAME } from '../../dsh/hook-settings'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { GROK_SYMLINK_CLEANUP_MARKER_SUFFIX } from '../../grok/grok-hook-symlink-cleanup-marker'
import { HERMES_PLUGIN_NAME } from '../../hermes/hermes-managed-plugin-source'
import { KIMI_MANAGED_HOOK_MARKERS } from '../../kimi/kimi-hook-config-toml'
import { KIRO_STANDALONE_HOOKS_FILE_NAME } from '../../kiro/standalone-hook-settings'
import { MUSE_MANAGED_HOOK_ENV_VARS } from '../../muse/hook-config-json'
import { MUSE_MANAGED_HOOKS_FILE_NAME } from '../../muse/hook-settings'
import { readShellStartupEnvVarsAsync } from '../../pty/shell-startup/shell-startup-env-async'
import { POSIX_HOOK_ASYNC_FLAG } from './commands/posix-hook-command'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './commands/windows-native-hook-executable'
import {
  OPENCODE_MARKER,
  OPENCODE_PLUGIN_FILES,
  PI_EXTENSION_FILES
} from './opencode-pi-plugin-hook-files'
import { resolvePluginHookDirectories } from './plugin-hook-directories'
import { HOOK_PARENT_CAPTURE } from './scripts/hook-process-capture'
import { MANAGED_HOOK_SCRIPTS_DIR_NAME } from './scripts/managed-hook-script-path'

export type LocalAgentHookFootprint = 'absent' | 'present' | 'unknown'
export type LocalAgentHookFootprintOptions = {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  timeoutMs?: number
}
type Footprint = LocalAgentHookFootprint
type Options = LocalAgentHookFootprintOptions
type Probe<T> = (x: T) => Promise<Footprint>
type EnumKind = 'profiles' | 'agents'
type Spec = readonly [dir: string, cfg?: string, hit?: string, env?: string, scan?: EnumKind]

const [MAX_BYTES, MAX_DIR_ENTRIES, DEFAULT_DEADLINE_MS] = [4 * 1024 * 1024, 64, 2_000]
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const UTF16LE = new TextDecoder('utf-16le', { fatal: true })
const ENCODED_CMD_RE =
  /-encodedcommand(?=[=\s"'\\,}\]]|$)(?:[\s=]+(?:\\?["'])?((?:\\\/|[^\s"'\\,}\]])*))?/gi
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/
const words = (s?: string) => (s ? s.split(' ') : [])
const OC_FILES = OPENCODE_PLUGIN_FILES.flatMap((f) => [f, openCodeTuiPluginDirName(f)])
const SHELL_ENVS = words(
  'CLAUDE_CONFIG_DIR CODEX_HOME QWEN_HOME QWEN_CONFIG_DIR QWEN_CLI_HOME QODER_CONFIG_DIR QODER_CLI_HOME QODERCN_CONFIG_DIR QODERCN_CLI_HOME FACTORY_HOME_OVERRIDE GROK_HOME COPILOT_HOME HERMES_HOME KIRO_HOME KIMI_CODE_HOME JCODE_HOME DSH_HOME ZCODE_CLI_SETTINGS_FILE XDG_CONFIG_HOME'
)
const MARKERS = [
  ...['/', '\\'].map((s) => `${s}${MANAGED_HOOK_SCRIPTS_DIR_NAME}${s}`),
  ...AGENT_HOOK_TARGETS.map((t) => `${t}-hook.`),
  ...words('claude openclaude qoder qoder-cn qwen-code codebuddy').map((t) => `${t}-statusline.`),
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME,
  CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME,
  ...ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES,
  ...ANTIGRAVITY_TUI_STATE_SCRIPT_NAMES,
  HERMES_PLUGIN_NAME,
  MUSE_MANAGED_HOOKS_FILE_NAME,
  DSH_MANAGED_HOOKS_FILE_NAME,
  ...OC_FILES,
  ...PI_EXTENSION_FILES,
  OPENCODE_MARKER,
  ...MUSE_MANAGED_HOOK_ENV_VARS.filter((n) => n.startsWith('ORCA_')),
  ORCA_SCRUB_SAFE_PANE_ENV,
  CURSOR_HOOK_RESPONSE_ENV,
  POSIX_HOOK_ASYNC_FLAG.trim(),
  HOOK_PARENT_CAPTURE.split('=')[0],
  ...Object.values(KIMI_MANAGED_HOOK_MARKERS),
  ...DSH_HOOK_MARKERS,
  ...'ORCA_ANTIGRAVITY_EVENT|ORCA_COPILOT_HOOK_EVENT|orca-agent-hook-form=|orca-agent-status-|# BEGIN ORCA AGENT STATUS HOOKS|# END ORCA AGENT STATUS HOOKS'.split(
    '|'
  )
].map((m) => m.toLowerCase())

const S = 'settings.json'
const H_HIT = `plugins/${HERMES_PLUGIN_NAME}`
const K_FILE = `hooks/${KIRO_STANDALONE_HOOKS_FILE_NAME}`
const G_HIT = `hooks/orca-status.json hooks/orca-status.json${GROK_SYMLINK_CLEANUP_MARKER_SUFFIX}`
const SPECS: Record<AgentHookTarget, Spec> = {
  claude: ['.claude', S],
  openclaude: ['.openclaude', S],
  codex: ['.codex', 'hooks.json config.toml', 'orca-agent-status.config.toml', 'CODEX_HOME'],
  qoder: ['.qoder', S, '', 'QODER_CONFIG_DIR +QODER_CLI_HOME'],
  'qoder-cn': ['.qoder-cn', S, '', 'QODERCN_CONFIG_DIR +QODERCN_CLI_HOME'],
  'qwen-code': ['.qwen', S, '', 'QWEN_HOME QWEN_CONFIG_DIR +QWEN_CLI_HOME'],
  codebuddy: ['.codebuddy', S],
  gemini: ['.gemini', S],
  antigravity: ['.gemini', 'config/hooks.json antigravity-cli/settings.json'],
  amp: ['xdg:amp', '', `plugins/${AMP_PLUGIN_FILE}`],
  cursor: ['.cursor', 'hooks.json'],
  droid: ['.factory', `${S} hooks.json hooks/hooks.json`, '', '+FACTORY_HOME_OVERRIDE'],
  'command-code': ['.commandcode', S],
  grok: ['.grok', 'hooks/orca-status.json.bak', G_HIT, 'GROK_HOME'],
  copilot: ['.copilot', 'hooks/orca.json.bak', 'hooks/orca.json', 'COPILOT_HOME'],
  hermes: ['.hermes', 'config.yaml', H_HIT, 'HERMES_HOME', 'profiles'],
  devin: ['', 'config.json'],
  kimi: ['.kimi-code', 'config.toml', '', 'KIMI_CODE_HOME'],
  muse: ['xdg:muse', S],
  zcode: ['.zcode/cli', 'config.json setting.json'],
  dsh: ['.dsh', 'cordis.patch.yml', '', 'DSH_HOME'],
  jcode: ['.jcode', 'config.toml', '', 'JCODE_HOME'],
  kiro: ['.kiro', `${K_FILE}.bak`, K_FILE, 'KIRO_HOME', 'agents']
}

const errCode = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
const hasMarker = (lower: string) => MARKERS.some((m) => lower.includes(m))

function scanText(text: string): Footprint {
  if (hasMarker(text.toLowerCase())) {
    return 'present'
  }
  let res: Footprint = 'absent'
  for (const [, token] of text.matchAll(ENCODED_CMD_RE)) {
    try {
      const r = token?.replaceAll('\\/', '/')
      const b = r && !(r.length % 4) && BASE64_RE.test(r) ? Buffer.from(r, 'base64') : null
      const d = b?.length && !(b.length % 2) ? UTF16LE.decode(b) : '\0'
      if (!d.includes('\0') && hasMarker(d.toLowerCase())) {
        return 'present'
      }
      res = d.includes('\0') ? 'unknown' : res
    } catch {
      res = 'unknown'
    }
  }
  return res
}

async function firstHit<T>(xs: Iterable<T>, sig: AbortSignal, fn: Probe<T>): Promise<Footprint> {
  let res: Footprint = 'absent'
  for (const x of xs) {
    if (sig.aborted) {
      return 'unknown'
    }
    const next = await fn(x)
    if (next === 'present') {
      return 'present'
    }
    res = next === 'unknown' ? 'unknown' : res
  }
  return res
}

async function checkFile(p: string, hit: boolean, signal: AbortSignal): Promise<Footprint> {
  try {
    await lstat(p)
    if (hit) {
      return 'present'
    }
  } catch (e) {
    return (hit ? isDefinitiveAbsence(e) : errCode(e) === 'ENOENT') ? 'absent' : 'unknown'
  }
  try {
    const f = await readNodeFileWithinLimit(p, MAX_BYTES, { regularFileOnly: true, signal })
    return f.buffer.length < f.stats.size || !f.buffer.length || f.buffer.includes(0)
      ? 'unknown'
      : scanText(UTF8.decode(f.buffer))
  } catch {
    return 'unknown'
  }
}

async function checkDir(dirPath: string, kind: EnumKind, signal: AbortSignal): Promise<Footprint> {
  const probes: [string, boolean][] = []
  let [count, overflow, opened] = [0, false, false]
  try {
    const dir = await opendir(dirPath)
    opened = true
    for await (const e of dir) {
      if (signal.aborted) {
        return 'unknown'
      }
      if (++count > MAX_DIR_ENTRIES) {
        overflow = true
        break
      }
      const c = join(dirPath, e.name)
      if (kind === 'profiles' && (e.isDirectory() || e.isSymbolicLink())) {
        probes.push(
          [join(c, H_HIT), true],
          [join(c, 'config.yaml'), false],
          [join(c, 'config.yaml.bak'), false]
        )
      } else if (kind === 'agents' && /\.json(?:\.bak)?$/i.test(e.name)) {
        probes.push([c, false])
      }
    }
  } catch (e) {
    return !opened && errCode(e) === 'ENOENT' ? 'absent' : 'unknown'
  }
  const res = await firstHit(probes, signal, ([p, hit]) => checkFile(p, hit, signal))
  return res === 'present' ? 'present' : overflow ? 'unknown' : res
}

async function scanAccount(opts: Options, signal: AbortSignal): Promise<Footprint> {
  const { homeDir, env = process.env, platform = process.platform } = opts
  const home = homeDir ?? homedir()
  const win = platform === 'win32'
  const keyOf = (p: string) => (win ? resolve(p).toLowerCase() : resolve(p))
  const uniq = (xs: readonly string[]) => [...new Map(xs.map((p) => [keyOf(p), p])).values()]
  const getEnv = (n: string) => readEnvironmentVariable(env, n, platform)
  const [shell, plugins] = await Promise.all([
    readShellStartupEnvVarsAsync(SHELL_ENVS, home, getEnv('SHELL'), getEnv('XDG_CONFIG_HOME')),
    resolvePluginHookDirectories(home, env, {})
  ])
  const vals = (n: string) => [getEnv(n), ...(shell[n] ?? [])]
  const clean = (r?: string) =>
    r?.trim() && !r.includes('\0')
      ? resolveAbsoluteDirOverride(expandLeadingHomePath(r.trim(), home), '', platform)
      : ''
  const usable = (rs: readonly (string | undefined)[], sub = '') =>
    rs
      .map(clean)
      .filter(Boolean)
      .map((d) => join(d, sub))
  const xdg = (app: string) =>
    [undefined, ...usable(vals('XDG_CONFIG_HOME'))].map((d) =>
      resolveXdgAppConfigDirectory(d ? { XDG_CONFIG_HOME: d } : {}, home, app)
    )
  const baseOf = (b: string) => (b.startsWith('xdg:') ? xdg(b.slice(4)) : b ? [join(home, b)] : [])
  const claudeEnv = readUserClaudeConfigDirAsSet(env, platform)
  const extraDirs: Partial<Record<AgentHookTarget, string[]>> = {
    claude: usable([claudeEnv, ...(shell.CLAUDE_CONFIG_DIR ?? [])]),
    devin: [
      join(home, win ? 'AppData/Roaming/devin' : '.config/devin'),
      ...usable(win ? [getEnv('APPDATA')] : [], 'devin')
    ],
    hermes: usable(win ? [getEnv('LOCALAPPDATA')] : [], 'hermes')
  }
  const skipCodex = usable([getEnv('ORCA_CODEX_HOME')]).map(keyOf)[0]
  const presence: string[] = []
  const configs = usable(vals('ZCODE_CLI_SETTINGS_FILE'))
  const dirs: [string, EnumKind][] = []
  for (const target of AGENT_HOOK_TARGETS) {
    const [baseDir, cfg, hit, envNames, enumKind] = SPECS[target]
    const raw = [
      ...baseOf(baseDir),
      ...words(envNames).flatMap((n) =>
        usable(vals(n.replace(/^\+/, '')), n.startsWith('+') ? baseDir : '')
      ),
      ...(extraDirs[target] ?? [])
    ]
    const all = target === 'hermes' ? [...raw, ...raw.map(hermesProfileRoot)] : raw
    for (const dir of uniq(all).filter((d) => target !== 'codex' || keyOf(d) !== skipCodex)) {
      presence.push(...words(hit).map((p) => join(dir, p)))
      configs.push(...words(cfg).map((c) => join(dir, c)))
      if (enumKind) {
        dirs.push([join(dir, enumKind), enumKind])
      }
    }
  }
  for (const dir of uniq([...xdg('opencode'), ...plugins.openCodeConfigDirs])) {
    presence.push(...OC_FILES.map((f) => join(dir, 'plugins', f)))
    configs.push(join(dir, 'tui.json'), join(dir, 'tui.jsonc'))
  }
  for (const { extensionDirs } of plugins.piAgentDirs) {
    presence.push(...extensionDirs.flatMap((d) => PI_EXTENSION_FILES.map((f) => join(d, f))))
  }
  const files = uniq(configs.flatMap((c) => (/\.bak$/i.test(c) ? [c] : [c, `${c}.bak`])))
  const probes: [string, boolean][] = [
    ...uniq(presence).map((p): [string, boolean] => [p, true]),
    ...files.map((f): [string, boolean] => [f, false])
  ]
  const r1 = await firstHit(probes, signal, ([p, h]) => checkFile(p, h, signal))
  const r2 =
    r1 === 'present' ? r1 : await firstHit(dirs, signal, ([p, k]) => checkDir(p, k, signal))
  return r2 === 'present' ? 'present' : signal.aborted || r1 === 'unknown' ? 'unknown' : r2
}

/** Read-only check for Orca hook traces left inside local agents' own folders. */
export async function readLocalAgentHookFootprint(opts: Options = {}): Promise<Footprint> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      scanAccount(opts, controller.signal),
      new Promise<'unknown'>((done) => {
        timer = setTimeout(() => {
          controller.abort()
          done('unknown')
        }, opts.timeoutMs ?? DEFAULT_DEADLINE_MS)
      })
    ])
  } catch {
    return 'unknown'
  } finally {
    clearTimeout(timer)
  }
}
