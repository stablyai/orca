import { lstat, opendir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import * as ht from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { ORCA_SCRUB_SAFE_PANE_ENV as PANE_ENV } from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { resolveXdgAppConfigDirectory } from '../../../shared/agent-launch/environment/xdg-app-config-directory'
import { openCodeTuiPluginDirName } from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { hermesProfileRoot } from '../../../shared/agent-launch/startup/hermes-profile'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { AMP_PLUGIN_FILE } from '../../amp/agent-status-plugin-source'
import { ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES as AG_HOOKS } from '../../antigravity/hook-events'
import { ANTIGRAVITY_TUI_STATE_SCRIPT_NAMES as AG_TUI } from '../../antigravity/tui-state-settings'
import { readUserClaudeConfigDirAsSet } from '../../claude-accounts/profiles/claude-profile-paths'
import { CLAUDE_HOOK_SETTINGS, getStatusLineScriptBaseName } from '../../claude/hooks/hook-settings'
import * as cur from '../../cursor/hook-script'
import { DSH_HOOK_MARKERS as DSH_MARKS } from '../../dsh/dsh-home-patch'
import { DSH_MANAGED_HOOKS_FILE_NAME as DSH_HOOKS } from '../../dsh/hook-settings'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { GROK_SYMLINK_CLEANUP_MARKER_SUFFIX as GROK_SUF } from '../../grok/grok-hook-symlink-cleanup-marker'
import { HERMES_PLUGIN_NAME as HERMES_PLUG } from '../../hermes/hermes-managed-plugin-source'
import { KIMI_MANAGED_HOOK_MARKERS as KIMI_MARKS } from '../../kimi/kimi-hook-config-toml'
import { KIRO_HOOK_EVENTS as KIRO_EVS } from '../../kiro/hook-settings'
import { KIRO_STANDALONE_HOOKS_FILE_NAME as KIRO_FILE } from '../../kiro/standalone-hook-settings'
import { MUSE_MANAGED_HOOK_ENV_VARS as MUSE_ENV } from '../../muse/hook-config-json'
import { MUSE_MANAGED_HOOKS_FILE_NAME as MUSE_HOOKS } from '../../muse/hook-settings'
import * as sh from '../../pty/shell-startup/shell-startup-env'
import { POSIX_HOOK_ASYNC_FLAG as POSIX_ASYNC } from './commands/posix-hook-command'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME as WIN_EXE } from './commands/windows-native-hook-executable'
import * as pf from './opencode-pi-plugin-hook-files'
import { resolvePluginHookDirectoriesFromEnv } from './plugin-hook-directories'
import { HOOK_PARENT_CAPTURE } from './scripts/hook-process-capture'
import { MANAGED_HOOK_SCRIPTS_DIR_NAME as HOOKS_DIR } from './scripts/managed-hook-script-path'

export type LocalAgentHookFootprint = 'absent' | 'present' | 'unknown'
export type LocalAgentHookFootprintOptions = {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  timeoutMs?: number
}
type F = LocalAgentHookFootprint
type Options = LocalAgentHookFootprintOptions
type Probe<T> = (x: T) => Promise<F>
type EnumKind = 'profiles' | 'agents' | 'fish'
type Spec = readonly [dir: string, cfg?: string, hit?: string, env?: string, scan?: EnumKind]

const [MAX_BYTES, MAX_DIR, DEADLINE_MS, MAX_ENC, MAX_ENC_BYTES] = [1048576, 64, 2_000, 16, 65536]
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const UTF16LE = new TextDecoder('utf-16le', { fatal: true })
const ENCODED_CMD_RE =
  /-encodedcommand(?=[=\s"'\\,}\]]|$)(?:[\s=]+(?:\\?["'])?((?:\\\/|[^\s"'\\,}\]])*))?/gi
const [BASE64_RE, WIN_ABS_RE] = [/^[A-Za-z0-9+/]+={0,2}$/, /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i]
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const lo = (s: string) => s.toLowerCase()
const alt = (xs: readonly string[]) => [...new Set(xs.map((s) => esc(lo(s))))].join('|')
const words = (s?: string) => (s ? s.split(' ') : [])
const exts = (s: string) => ['.sh', '.cmd', '.ps1'].map((e) => s + e)
const OC_FILES = pf.OPENCODE_PLUGIN_FILES.flatMap((f) => [f, openCodeTuiPluginDirName(f)])
const CUR_WRAP = cur.CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME
const SHARED_FILES = [WIN_EXE, CUR_WRAP, ...AG_HOOKS, ...AG_TUI, MUSE_HOOKS, DSH_HOOKS]
const HOOK_TARGETS = ht.AGENT_HOOK_TARGETS.filter((t) => t !== 'amp' && t !== 'hermes')
const SL_BASE = getStatusLineScriptBaseName(CLAUDE_HOOK_SETTINGS)
const STEMS = [...HOOK_TARGETS.map((t) => `${t}-hook`), SL_BASE]
const ORCA_HOOK_SCRIPT_RE = new RegExp(
  `(?:^|[\\s"'\\\\/])${HOOKS_DIR}[\\\\/]+(?:${alt([...SHARED_FILES, ...STEMS.flatMap(exts)])})(?=$|[^a-z0-9._/\\\\-]|\\\\["'nrt])`
)
const WHOLE_A = [...SHARED_FILES, HERMES_PLUG, ...OC_FILES, ...pf.PI_EXTENSION_FILES]
const ORCA_ENVS = [PANE_ENV, cur.CURSOR_HOOK_RESPONSE_ENV, HOOK_PARENT_CAPTURE.split('=')[0]]
const WHOLE_B = [...ORCA_ENVS, ...MUSE_ENV.filter((n) => n.startsWith('ORCA_'))]
const DSH_IDS = DSH_MARKS.filter((m) => !m.startsWith('#'))
const KIRO_IDS = KIRO_EVS.map((e) => `orca-agent-status-${e}`)
const EXTRA_NAMES = words('orca-agent-status ORCA_ANTIGRAVITY_EVENT ORCA_COPILOT_HOOK_EVENT')
const ALL_WHOLE = [...WHOLE_A, ...WHOLE_B, ...DSH_IDS, ...KIRO_IDS, ...EXTRA_NAMES]
const NAME_MARKER_RE = new RegExp(
  `(?<![a-z0-9_-])(?:(?:${alt(ALL_WHOLE)})(?![a-z0-9_-])|${esc(lo(pf.OPENCODE_MARKER))}|orca-agent-hook-form=)`
)
const DSH_B = DSH_MARKS.filter((m) => m.startsWith('#'))
const KIMI_B = Object.values(KIMI_MARKS)
const CODEX_B = '# BEGIN ORCA AGENT STATUS HOOKS|# END ORCA AGENT STATUS HOOKS'.split('|')
const BLOCK_MARKERS = [POSIX_ASYNC.trim(), ...KIMI_B, ...DSH_B, ...CODEX_B].map(lo)

const [S, H_HIT] = ['settings.json', `plugins/${HERMES_PLUG}`]
const G_HIT = `hooks/orca-status.json hooks/orca-status.json${GROK_SUF}`
const SPECS: Record<ht.AgentHookTarget, Spec> = {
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
  kiro: ['.kiro', '', `hooks/${KIRO_FILE}`, 'KIRO_HOME', 'agents']
}
const STARTUP_FILES = [sh.ZSH_ENV_FILE, ...sh.ZSH_AFTER_ENV_FILES, ...sh.BASH_LOGIN_FILES]
const HOME_VARS = [
  ...words('CLAUDE_CONFIG_DIR XDG_CONFIG_HOME PI_CODING_AGENT_DIR PRIME_AGENT_CODING_AGENT_DIR'),
  ...words('PI_CONFIG_DIR ZCODE_CLI_SETTINGS_FILE'),
  ...Object.values(SPECS).flatMap(([, , , e]) => words(e).map((n) => n.replace(/^\+/, '')))
]
const errCode = (e: unknown) => (e instanceof Error && 'code' in e ? e.code : undefined)
const hasMarker = (s: string) =>
  ORCA_HOOK_SCRIPT_RE.test(s) || NAME_MARKER_RE.test(s) || BLOCK_MARKERS.some((m) => s.includes(m))

function scanText(text: string): F {
  if (hasMarker(text.toLowerCase())) {
    return 'present'
  }
  let [res, count]: [F, number] = ['absent', 0]
  for (const [, tok] of text.matchAll(ENCODED_CMD_RE)) {
    if (++count > MAX_ENC) {
      return 'unknown'
    }
    const r = tok && tok.length <= MAX_ENC_BYTES ? tok.replaceAll('\\/', '/') : ''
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

async function firstHit<T>(xs: Iterable<T>, sig: AbortSignal, fn: Probe<T>): Promise<F> {
  let res: F = 'absent'
  for (const x of xs) {
    const next = sig.aborted ? 'unknown' : await fn(x)
    if (next === 'present' || sig.aborted) {
      return sig.aborted ? 'unknown' : 'present'
    }
    res = next === 'unknown' ? 'unknown' : res
  }
  return sig.aborted ? 'unknown' : res
}

async function checkFile(p: string, hit: boolean, sig: AbortSignal, scan = scanText): Promise<F> {
  let sym = false
  try {
    sym = !sig.aborted && (await lstat(p)).isSymbolicLink()
    if (sig.aborted || hit) {
      return sig.aborted ? 'unknown' : 'present'
    }
  } catch (e) {
    return (hit ? isDefinitiveAbsence(e) : errCode(e) === 'ENOENT') ? 'absent' : 'unknown'
  }
  const target = sym ? await realpath(p).catch(() => '') : p
  let primary: F = 'unknown'
  if (target && !sig.aborted) {
    try {
      const ro = { regularFileOnly: true, signal: sig }
      const { buffer: b, stats } = await readNodeFileWithinLimit(target, MAX_BYTES, ro)
      const ok = !sig.aborted && b.length === stats.size && b.length > 0 && !b.includes(0)
      primary = ok ? scan(UTF8.decode(b)) : 'unknown'
    } catch {}
  }
  const skip = sig.aborted || !sym || !target || primary === 'present' || scan !== scanText
  if (skip || /\.bak$/i.test(p)) {
    return sig.aborted ? 'unknown' : primary
  }
  const bak = await checkFile(`${target}.bak`, false, sig, scan)
  return bak === 'present' ? 'present' : primary === 'unknown' ? 'unknown' : bak
}

async function checkDir(dirPath: string, kind: EnumKind, sig: AbortSignal, scan = scanText) {
  const probes: [string, boolean][] = []
  let [count, overflow, opened] = [0, false, false]
  try {
    const dir = await opendir(dirPath)
    opened = true
    for await (const e of dir) {
      if (sig.aborted) {
        return 'unknown'
      }
      if (++count > MAX_DIR) {
        overflow = true
        break
      }
      const c = join(dirPath, e.name)
      if (kind === 'profiles' && (e.isDirectory() || e.isSymbolicLink())) {
        probes.push([join(c, H_HIT), true], [join(c, `${H_HIT}.bak`), true])
        probes.push([join(c, 'config.yaml'), false], [join(c, 'config.yaml.bak'), false])
      } else if (kind === 'agents' && /\.json(?:\.bak)?$/i.test(e.name)) {
        probes.push([c, false])
      } else if (kind === 'fish' && e.name.endsWith(sh.FISH_SNIPPET_SUFFIX)) {
        probes.push([c, false])
      }
    }
  } catch (e) {
    return !opened && errCode(e) === 'ENOENT' ? 'absent' : 'unknown'
  }
  const res = await firstHit(probes, sig, ([p, h]) => checkFile(p, h, sig, scan))
  return res === 'present' ? 'present' : overflow ? 'unknown' : res
}

async function scanAccount(opts: Options, sig: AbortSignal): Promise<F> {
  // adoptLoginShellAgentHomes covers only GROK_HOME and KIRO_HOME; startup files cover unset overrides.
  const { homeDir, env = process.env, platform = process.platform } = opts
  const [home, win] = [homeDir ?? homedir(), platform === 'win32']
  const keyOf = (p: string) => (win ? resolve(p).toLowerCase() : resolve(p))
  const uniq = (xs: readonly string[]) => [...new Map(xs.map((p) => [keyOf(p), p])).values()]
  const withBak = (xs: readonly string[], hit: boolean): [string, boolean][] =>
    uniq(xs.flatMap((p) => (/\.bak$/i.test(p) ? [p] : [p, `${p}.bak`]))).map((p) => [p, hit])
  const getEnv = (n: string) => readEnvironmentVariable(env, n, platform)
  let bad = false
  const absDir = (r?: string, mark = true) => {
    const ex = r?.trim() && !r.includes('\0') ? expandLeadingHomePath(r.trim(), home) : ''
    const ok = ex && (win ? WIN_ABS_RE.test(ex) : ex.startsWith('/')) ? ex : ''
    bad ||= mark && Boolean(r?.trim() && !ok)
    return ok
  }
  const dirOf = (r?: string, sub = '') => [absDir(r)].filter(Boolean).map((d) => join(d, sub))
  const [xdgDir, piCfg] = [absDir(getEnv('XDG_CONFIG_HOME')), getEnv('PI_CONFIG_DIR')?.trim()]
  const plugins = resolvePluginHookDirectoriesFromEnv(home, {
    XDG_CONFIG_HOME: xdgDir || undefined,
    PI_CODING_AGENT_DIR: absDir(getEnv('PI_CODING_AGENT_DIR')) || undefined,
    PRIME_AGENT_CODING_AGENT_DIR: absDir(getEnv('PRIME_AGENT_CODING_AGENT_DIR')) || undefined,
    PI_CONFIG_DIR: piCfg || undefined
  })
  const omp = plugins.piAgentDirs.find((e) => e.agent === 'omp')
  bad ||= Boolean(piCfg && (/^[\\/]/.test(piCfg) || (omp?.extensionDirs.length ?? 0) < 2))
  const xdgEnvs = xdgDir ? [{}, { XDG_CONFIG_HOME: xdgDir }] : [{}]
  const xdg = (a: string) => xdgEnvs.map((e) => resolveXdgAppConfigDirectory(e, home, a))
  const baseOf = (b: string) => (b.startsWith('xdg:') ? xdg(b.slice(4)) : b ? [join(home, b)] : [])
  const devin = join(home, win ? 'AppData/Roaming/devin' : '.config/devin')
  const clDir = readUserClaudeConfigDirAsSet(env, platform)
  const extra: Partial<Record<ht.AgentHookTarget, string[]>> = {
    claude: dirOf(clDir),
    devin: [devin, ...(win ? dirOf(getEnv('APPDATA'), 'devin') : [])],
    hermes: win ? dirOf(getEnv('LOCALAPPDATA'), 'hermes') : []
  }
  const skip = absDir(getEnv('ORCA_CODEX_HOME'), false)
  const piDirs = plugins.piAgentDirs.flatMap((p) => p.extensionDirs)
  const presence = piDirs.flatMap((d) => pf.PI_EXTENSION_FILES.map((f) => join(d, f)))
  const configs = dirOf(getEnv('ZCODE_CLI_SETTINGS_FILE'))
  const dirs: [string, EnumKind][] = []
  const ed = (n: string, b: string) => dirOf(getEnv(n.replace(/^\+/, '')), n[0] === '+' ? b : '')
  for (const t of ht.AGENT_HOOK_TARGETS) {
    const [b, cfg, hit, envs, kind] = SPECS[t]
    const raw = [...baseOf(b), ...words(envs).flatMap((n) => ed(n, b)), ...(extra[t] ?? [])]
    const all = t === 'hermes' ? [...raw, ...raw.map(hermesProfileRoot)] : raw
    for (const dir of uniq(all).filter((d) => t !== 'codex' || !skip || keyOf(d) !== keyOf(skip))) {
      presence.push(...words(hit).map((p) => join(dir, p)))
      configs.push(...words(cfg).map((c) => join(dir, c)))
      if (kind) {
        dirs.push([join(dir, kind), kind])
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
  if (r2 === 'present' || sig.aborted || bad || r1 === 'unknown' || r2 === 'unknown') {
    return r2 === 'present' ? 'present' : 'unknown'
  }
  const unset = HOME_VARS.filter((n) => !(n === 'CLAUDE_CONFIG_DIR' ? clDir : getEnv(n))?.trim())
  const pat = unset.length ? `(?<![A-Za-z0-9_])(?:${unset.join('|')})(?![A-Za-z0-9_])` : ''
  const re = pat ? new RegExp(pat, win ? 'i' : '') : null
  const scanRc = (text: string): F => (re?.test(text) ? 'unknown' : 'absent')
  const fish = uniq(xdg('fish'))
  const rc = STARTUP_FILES.map((f) => join(home, f))
  fish.forEach((d) => rc.push(join(d, sh.FISH_CONFIG_FILE)))
  const r3 = await firstHit(rc, sig, (p) => checkFile(p, false, sig, scanRc))
  const fdir = (d: string) => checkDir(join(d, sh.FISH_SNIPPET_DIR), 'fish', sig, scanRc)
  return sig.aborted || r3 === 'unknown' ? 'unknown' : firstHit(fish, sig, fdir)
}

/** Read-only check for Orca hook traces left inside local agents' own folders. */
export async function readLocalAgentHookFootprint(opts: Options = {}): Promise<F> {
  const [ac, ms] = [new AbortController(), opts.timeoutMs ?? DEADLINE_MS]
  let timer: ReturnType<typeof setTimeout> | undefined
  const dl = new Promise<'unknown'>((done) => {
    const stop = () => {
      ac.abort()
      done('unknown')
    }
    timer = setTimeout(stop, Math.max(ms, 0))
  })
  try {
    return ms <= 0 ? 'unknown' : await Promise.race([scanAccount(opts, ac.signal), dl])
  } catch {
    return 'unknown'
  } finally {
    clearTimeout(timer)
  }
}
