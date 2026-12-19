import { lstat, opendir, realpath } from 'node:fs/promises'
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
import { POSIX_HOOK_ASYNC_FLAG } from './commands/posix-hook-command'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './commands/windows-native-hook-executable'
import {
  OPENCODE_MARKER,
  OPENCODE_PLUGIN_FILES,
  PI_EXTENSION_FILES
} from './opencode-pi-plugin-hook-files'
import { resolvePluginHookDirectoriesFromEnv } from './plugin-hook-directories'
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

const [MAX_BYTES, MAX_DIR_ENTRIES, DEFAULT_DEADLINE_MS] = [1024 * 1024, 64, 2_000]
const [MAX_ENCODED, MAX_ENCODED_BYTES] = [16, 64 * 1024]
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const UTF16LE = new TextDecoder('utf-16le', { fatal: true })
const ENCODED_CMD_RE =
  /-encodedcommand(?=[=\s"'\\,}\]]|$)(?:[\s=]+(?:\\?["'])?((?:\\\/|[^\s"'\\,}\]])*))?/gi
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/
const ORCA_HOOK_DIR_RE = new RegExp(
  `(?:(?:^|[\\s"'\\\\/])\\.orca|[\\\\/](?:orca(?:-dev|-ide)?|orca-dev-wt[\\\\/]+[^\\\\/"'\\r\\n]+))[\\\\/]+${MANAGED_HOOK_SCRIPTS_DIR_NAME}[\\\\/]`,
  'i'
)
const words = (s?: string) => (s ? s.split(' ') : [])
const OC_FILES = OPENCODE_PLUGIN_FILES.flatMap((f) => [f, openCodeTuiPluginDirName(f)])
const EXTRA_MARKERS =
  'ORCA_ANTIGRAVITY_EVENT|ORCA_COPILOT_HOOK_EVENT|orca-agent-hook-form=|orca-agent-status-|# BEGIN ORCA AGENT STATUS HOOKS|# END ORCA AGENT STATUS HOOKS'
const MARKERS = [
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
  ...EXTRA_MARKERS.split('|')
].map((m) => m.toLowerCase())

const [S, H_HIT] = ['settings.json', `plugins/${HERMES_PLUGIN_NAME}`]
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
  grok: ['.grok', '', G_HIT, 'GROK_HOME'],
  copilot: ['.copilot', '', 'hooks/orca.json', 'COPILOT_HOME'],
  hermes: ['.hermes', 'config.yaml', H_HIT, 'HERMES_HOME', 'profiles'],
  devin: ['', 'config.json'],
  kimi: ['.kimi-code', 'config.toml', '', 'KIMI_CODE_HOME'],
  muse: ['xdg:muse', S],
  zcode: ['.zcode/cli', 'config.json setting.json'],
  dsh: ['.dsh', 'cordis.patch.yml', '', 'DSH_HOME'],
  jcode: ['.jcode', 'config.toml', '', 'JCODE_HOME'],
  kiro: ['.kiro', '', `hooks/${KIRO_STANDALONE_HOOKS_FILE_NAME}`, 'KIRO_HOME', 'agents']
}

const errCode = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
const hasMarker = (s: string) => ORCA_HOOK_DIR_RE.test(s) || MARKERS.some((m) => s.includes(m))

function scanText(text: string): Footprint {
  if (hasMarker(text.toLowerCase())) {
    return 'present'
  }
  let [res, count]: [Footprint, number] = ['absent', 0]
  for (const [, token] of text.matchAll(ENCODED_CMD_RE)) {
    if (++count > MAX_ENCODED) {
      return 'unknown'
    }
    const r = token && token.length <= MAX_ENCODED_BYTES ? token.replaceAll('\\/', '/') : ''
    const b = r && !(r.length % 4) && BASE64_RE.test(r) ? Buffer.from(r, 'base64') : null
    let d = '\0'
    try {
      d = b?.length && !(b.length % 2) ? UTF16LE.decode(b) : '\0'
    } catch {}
    if (!d.includes('\0') && hasMarker(d.toLowerCase())) {
      return 'present'
    }
    res = d.includes('\0') ? 'unknown' : res
  }
  return res
}

async function firstHit<T>(xs: Iterable<T>, sig: AbortSignal, fn: Probe<T>): Promise<Footprint> {
  let res: Footprint = 'absent'
  for (const x of xs) {
    const next = sig.aborted ? 'unknown' : await fn(x)
    if (next === 'present' || sig.aborted) {
      return sig.aborted ? 'unknown' : 'present'
    }
    res = next === 'unknown' ? 'unknown' : res
  }
  return sig.aborted ? 'unknown' : res
}

async function checkFile(p: string, hit: boolean, signal: AbortSignal): Promise<Footprint> {
  let sym = false
  try {
    sym = !signal.aborted && (await lstat(p)).isSymbolicLink()
    if (signal.aborted || hit) {
      return signal.aborted ? 'unknown' : 'present'
    }
  } catch (e) {
    return (hit ? isDefinitiveAbsence(e) : errCode(e) === 'ENOENT') ? 'absent' : 'unknown'
  }
  const target = sym ? await realpath(p).catch(() => '') : p
  const primary: Footprint = target
    ? await readNodeFileWithinLimit(target, MAX_BYTES, { regularFileOnly: true, signal }).then(
        ({ buffer: b, stats }) =>
          signal.aborted || b.length < stats.size || !b.length || b.includes(0)
            ? 'unknown'
            : scanText(UTF8.decode(b)),
        () => 'unknown'
      )
    : 'unknown'
  if (!sym || !target || primary === 'present' || /\.bak$/i.test(p)) {
    return primary
  }
  const bak = await checkFile(`${target}.bak`, false, signal)
  return bak === 'present' ? 'present' : primary === 'unknown' ? 'unknown' : bak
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
        probes.push([join(c, H_HIT), true], [join(c, `${H_HIT}.bak`), true])
        probes.push([join(c, 'config.yaml'), false], [join(c, 'config.yaml.bak'), false])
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

async function scanAccount(opts: Options, sig: AbortSignal): Promise<Footprint> {
  // Callers run after adoptLoginShellAgentHomes (agent-home-login-shell.ts), matching the installers.
  const { homeDir, env = process.env, platform = process.platform } = opts
  const [home, win] = [homeDir ?? homedir(), platform === 'win32']
  const keyOf = (p: string) => (win ? resolve(p).toLowerCase() : resolve(p))
  const uniq = (xs: readonly string[]) => [...new Map(xs.map((p) => [keyOf(p), p])).values()]
  const withBak = (xs: readonly string[], hit: boolean): [string, boolean][] =>
    uniq(xs.flatMap((p) => (/\.bak$/i.test(p) ? [p] : [p, `${p}.bak`]))).map((p) => [p, hit])
  const getEnv = (n: string) => readEnvironmentVariable(env, n, platform)
  const absDir = (r?: string) =>
    r?.trim() && !r.includes('\0')
      ? resolveAbsoluteDirOverride(expandLeadingHomePath(r.trim(), home), '', platform)
      : ''
  let bad = false
  const clean = (r?: string) => {
    const ok = absDir(r)
    bad ||= Boolean(r?.trim() && !ok)
    return ok
  }
  const dirOf = (r?: string, sub = '') => (clean(r) ? [join(absDir(r), sub)] : [])
  const [xdgDir, piCfg] = [clean(getEnv('XDG_CONFIG_HOME')), getEnv('PI_CONFIG_DIR')?.trim()]
  const plugins = resolvePluginHookDirectoriesFromEnv(home, {
    XDG_CONFIG_HOME: xdgDir || undefined,
    PI_CODING_AGENT_DIR: clean(getEnv('PI_CODING_AGENT_DIR')) || undefined,
    PRIME_AGENT_CODING_AGENT_DIR: clean(getEnv('PRIME_AGENT_CODING_AGENT_DIR')) || undefined,
    PI_CONFIG_DIR: piCfg || undefined
  })
  const omp = plugins.piAgentDirs.find((e) => e.agent === 'omp')
  bad ||= Boolean(piCfg) && (omp?.extensionDirs.length ?? 0) < 2
  const xdg = (app: string) =>
    (xdgDir ? [{}, { XDG_CONFIG_HOME: xdgDir }] : [{}]).map((e) =>
      resolveXdgAppConfigDirectory(e, home, app)
    )
  const baseOf = (b: string) => (b.startsWith('xdg:') ? xdg(b.slice(4)) : b ? [join(home, b)] : [])
  const devin = join(home, win ? 'AppData/Roaming/devin' : '.config/devin')
  const extra: Partial<Record<AgentHookTarget, string[]>> = {
    claude: dirOf(readUserClaudeConfigDirAsSet(env, platform)),
    devin: [devin, ...(win ? dirOf(getEnv('APPDATA'), 'devin') : [])],
    hermes: win ? dirOf(getEnv('LOCALAPPDATA'), 'hermes') : []
  }
  const skip = absDir(getEnv('ORCA_CODEX_HOME'))
  const skipKey = skip ? keyOf(skip) : ''
  const presence = plugins.piAgentDirs.flatMap((p) =>
    p.extensionDirs.flatMap((d) => PI_EXTENSION_FILES.map((f) => join(d, f)))
  )
  const configs = dirOf(getEnv('ZCODE_CLI_SETTINGS_FILE'))
  const dirs: [string, EnumKind][] = []
  const envDir = (n: string, b: string) =>
    dirOf(getEnv(n.replace(/^\+/, '')), n[0] === '+' ? b : '')
  for (const target of AGENT_HOOK_TARGETS) {
    const [baseDir, cfg, hit, envNames, enumKind] = SPECS[target]
    const raw = [
      ...baseOf(baseDir),
      ...words(envNames).flatMap((n) => envDir(n, baseDir)),
      ...(extra[target] ?? [])
    ]
    const all = target === 'hermes' ? [...raw, ...raw.map(hermesProfileRoot)] : raw
    for (const dir of uniq(all).filter((d) => target !== 'codex' || keyOf(d) !== skipKey)) {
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
  const probes = [...withBak(presence, true), ...withBak(configs, false)]
  const r1 = await firstHit(probes, sig, ([p, h]) => checkFile(p, h, sig))
  const r2 = r1 === 'present' ? r1 : await firstHit(dirs, sig, ([p, k]) => checkDir(p, k, sig))
  return r2 === 'present' ? 'present' : sig.aborted || bad || r1 === 'unknown' ? 'unknown' : r2
}

/** Read-only check for Orca hook traces left inside local agents' own folders. */
export async function readLocalAgentHookFootprint(opts: Options = {}): Promise<Footprint> {
  const [ac, ms] = [new AbortController(), opts.timeoutMs ?? DEFAULT_DEADLINE_MS]
  let timer: ReturnType<typeof setTimeout> | undefined
  const dl = new Promise<'unknown'>((done) => {
    timer = setTimeout(
      () => {
        ac.abort()
        done('unknown')
      },
      Math.max(ms, 0)
    )
  })
  try {
    return ms <= 0 ? 'unknown' : await Promise.race([scanAccount(opts, ac.signal), dl])
  } catch {
    return 'unknown'
  } finally {
    clearTimeout(timer)
  }
}
