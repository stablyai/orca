import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import type * as NodeOs from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_TARGETS,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

type StallOp = 'lstat' | 'realpath'
type StallState = {
  op: StallOp
  path: string
  gate: Promise<void>
  onHit: () => void
  onDone: () => void
}

const { state, resetState } = vi.hoisted(() => {
  const init = <T>(value: T): T => value
  const fresh = () => ({
    home: '',
    shortReadPath: '',
    stall: init<StallState | null>(null),
    lstatCalls: 0,
    realpathCalls: 0,
    openCalls: 0,
    opendirCalls: 0,
    openedDirs: init<string[]>([])
  })
  const s = fresh()
  return { state: s, resetState: () => Object.assign(s, fresh()) }
})

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => state.home || actual.homedir() }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  async function maybeStall<T>(op: StallOp, path: unknown, run: () => Promise<T>): Promise<T> {
    const result = await run()
    if (state.stall?.op === op && String(path) === state.stall.path) {
      const { gate, onHit, onDone } = state.stall
      state.stall = null
      onHit()
      await gate
      onDone()
    }
    return result
  }
  const lstat = new Proxy(actual.lstat, {
    apply(target, thisArg, argArray) {
      state.lstatCalls++
      return maybeStall('lstat', argArray[0], () => Reflect.apply(target, thisArg, argArray))
    }
  })
  const realpath = new Proxy(actual.realpath, {
    apply(target, thisArg, argArray) {
      state.realpathCalls++
      return maybeStall('realpath', argArray[0], () => Reflect.apply(target, thisArg, argArray))
    }
  })
  const opendir = new Proxy(actual.opendir, {
    apply(target, thisArg, argArray) {
      state.opendirCalls++
      state.openedDirs.push(String(argArray[0]))
      return Reflect.apply(target, thisArg, argArray)
    }
  })
  const readdir = new Proxy(actual.readdir, {
    apply(target, thisArg, argArray) {
      state.openedDirs.push(String(argArray[0]))
      return Reflect.apply(target, thisArg, argArray)
    }
  })
  const open: typeof actual.open = async (path, ...rest) => {
    state.openCalls++
    const handle = await actual.open(path, ...rest)
    if (state.shortReadPath && String(path) === state.shortReadPath) {
      const target = state.shortReadPath
      const realStat = handle.stat.bind(handle)
      Object.defineProperty(handle, 'stat', {
        value: async () => {
          const stats = await realStat()
          await actual.truncate(target, 2)
          return stats
        }
      })
    }
    return handle
  }
  return { ...actual, lstat, realpath, opendir, readdir, open }
})

import { ampHookService } from '../../amp/hook-service'
import { antigravityHookService } from '../../antigravity/hook-service'
import { claudeHookService } from '../../claude/hook-service'
import { codebuddyHookService } from '../../codebuddy/hook-service'
import { reconcileRealHomeCodexHookEntries } from '../../codex/hooks/reconciliation/codex-real-home-hook-install'
import { commandCodeHookService } from '../../command-code/hook-service'
import { copilotHookService } from '../../copilot/hook-service'
import { cursorHookService } from '../../cursor/hook-service'
import { devinHookService } from '../../devin/hook-service'
import { droidHookService } from '../../droid/hook-service'
import { dshHookService } from '../../dsh/hook-service'
import { geminiHookService } from '../../gemini/hook-service'
import { grokHookService } from '../../grok/hook-service'
import { hermesHookService } from '../../hermes/hook-service'
import { jcodeHookService } from '../../jcode/hook-service'
import { kimiHookService } from '../../kimi/hook-service'
import { kiroHookService } from '../../kiro/hook-service'
import { buildKiroStandaloneHooksFile } from '../../kiro/standalone-hook-settings'
import { museHookService } from '../../muse/hook-service'
import { openClaudeHookService } from '../../openclaude/hook-service'
import { openCode2HookService, openCodeHookService } from '../../opencode/status-hooks/hook-service'
import { piTitlebarExtensionService } from '../../pi/managed-extensions/titlebar-extension-service'
import { qoderCnHookService, qoderHookService } from '../../qoder/hook-service'
import { qwenCodeHookService } from '../../qwen-code/hook-service'
import { zcodeHookService } from '../../zcode/hook-service'
import { collectFootprintCandidates } from './local-agent-hook-footprint-candidates'
import { readLocalAgentHookFootprint } from './local-agent-hook-footprint'

type PluginAgent = 'opencode' | 'opencode2' | 'pi' | 'omp' | 'prime-agent'
const PLUGIN_AGENTS: readonly PluginAgent[] = ['opencode', 'opencode2', 'pi', 'omp', 'prime-agent']

const CLEARED_ENV_KEYS: readonly string[] = [
  'CLAUDE_CONFIG_DIR CODEX_HOME ORCA_CODEX_HOME QWEN_HOME QWEN_CONFIG_DIR QWEN_CLI_HOME',
  'QODER_CONFIG_DIR QODER_CLI_HOME QODERCN_CONFIG_DIR QODERCN_CLI_HOME FACTORY_HOME_OVERRIDE',
  'GROK_HOME COPILOT_HOME HERMES_HOME KIRO_HOME KIMI_CODE_HOME JCODE_HOME DSH_HOME',
  'ZCODE_CLI_SETTINGS_FILE XDG_CONFIG_HOME PI_CODING_AGENT_DIR PRIME_AGENT_CODING_AGENT_DIR',
  'PI_CONFIG_DIR'
]
  .join(' ')
  .split(' ')

const createdDirs: string[] = []
const chmodRestore: string[] = []

setAppEnvironment({
  getPath: () => join(state.home, 'userData'),
  getAppPath: () => join(state.home, 'app'),
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

function makeTempHome(): { home: string; env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), 'orca-footprint-test-'))
  createdDirs.push(home)
  state.home = home
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    SHELL: '/bin/zsh',
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    ORCA_USER_DATA_PATH: join(home, 'userData')
  }
  for (const key of CLEARED_ENV_KEYS) {
    env[key] = ''
    vi.stubEnv(key, '')
  }
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      vi.stubEnv(key, value)
    }
  }
  return { home, env }
}

function writeFile(filePath: string, content: string | Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content)
}

const put = (rel: string, data: string | Buffer) => (h: string) => writeFile(join(h, rel), data)

function removeOrcaOwnFolders(home: string): void {
  for (const rel of ['.orca', 'userData', join('.config', 'orca')]) {
    rmSync(join(home, rel), { recursive: true, force: true })
  }
}

function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      const rel = relative(root, full)
      const info = lstatSync(full)
      if (info.isSymbolicLink()) {
        out[rel] = `symlink:${info.mode}`
      } else if (info.isDirectory()) {
        out[rel] = `dir:${info.mode}`
        walk(full)
      } else {
        out[rel] = `file:${info.mode}:${info.size}:${readFileSync(full).toString('base64')}`
      }
    }
  }
  walk(root)
  return out
}

function listChangedFiles(root: string, before: Record<string, string>): [string, Buffer][] {
  const out: [string, Buffer][] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      const rel = relative(root, full)
      const info = lstatSync(full)
      if (info.isDirectory()) {
        walk(full)
      } else if (info.isFile()) {
        const bytes = readFileSync(full)
        const sig = `file:${info.mode}:${info.size}:${bytes.toString('base64')}`
        if (before[rel] !== sig) {
          out.push([rel, bytes])
        }
      }
    }
  }
  walk(root)
  return out
}

const REGISTRY_INSTALLERS: Record<AgentHookTarget, () => unknown> = {
  claude: () => claudeHookService.install(),
  openclaude: () => openClaudeHookService.install(),
  codex: () =>
    reconcileRealHomeCodexHookEntries({
      hashes: null,
      isEnabled: () => true,
      convertOlderForms: true
    }),
  qoder: () => qoderHookService.install(),
  'qoder-cn': () => qoderCnHookService.install(),
  'qwen-code': () => qwenCodeHookService.install(),
  codebuddy: () => codebuddyHookService.install(),
  gemini: () => geminiHookService.install(),
  antigravity: () => antigravityHookService.install(),
  amp: () => ampHookService.install(),
  cursor: () => cursorHookService.install(),
  droid: () => droidHookService.install(),
  'command-code': () => commandCodeHookService.install(),
  grok: () => grokHookService.install({ userInitiated: true }),
  copilot: () => copilotHookService.install(),
  hermes: () => hermesHookService.install(),
  devin: () => devinHookService.install(),
  kimi: () => kimiHookService.install(),
  muse: () => museHookService.install(),
  zcode: () => zcodeHookService.install(),
  dsh: () => dshHookService.install(),
  jcode: () => jcodeHookService.install(),
  kiro: () => kiroHookService.install()
}

const PLUGIN_INSTALLERS: Record<PluginAgent, (home: string) => void> = {
  opencode: () => {
    openCodeHookService.buildPtyEnv('test-pty')
  },
  opencode2: () => {
    openCode2HookService.buildPtyEnv('test-pty')
  },
  pi: (h) => piTitlebarExtensionService.installManagedExtensions(join(h, '.pi', 'agent'), 'pi'),
  omp: (h) => piTitlebarExtensionService.installManagedExtensions(join(h, '.omp', 'agent'), 'omp'),
  'prime-agent': (h) =>
    piTitlebarExtensionService.installManagedExtensions(join(h, '.prime', 'agent'), 'prime-agent')
}

function isMarkerlessCodexTrustToml(bytes: Buffer, home: string): boolean {
  const text = bytes.toString('utf8').replaceAll(home, '<HOME>')
  if (/orca|agent-hooks/i.test(text)) {
    return false
  }
  let [inState, inSub, hashes] = [false, false, 0]
  for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
    if (!line) {
      continue
    }
    if (line === '[hooks.state]') {
      ;[inState, inSub] = [true, false]
    } else if (/^\[hooks\.state\.(?:"[^"]+"|'[^']+')\]$/.test(line)) {
      ;[inState, inSub] = [true, true]
    } else if (inSub && /^trusted_hash = "sha256:[0-9a-f]+"$/.test(line)) {
      hashes++
    } else if (
      inState &&
      !inSub &&
      /^"[^"]+" = \{ trusted_hash = "sha256:[0-9a-f]+", enabled = (?:true|false) \}$/.test(line)
    ) {
      hashes++
    } else if (!(inSub && /^enabled = (?:true|false)$/.test(line))) {
      return false
    }
  }
  return hashes > 0
}

afterEach(() => {
  resetState()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const file of chmodRestore.splice(0)) {
    try {
      chmodSync(file, 0o600)
    } catch {}
  }
  const tmpRoot = resolve(tmpdir())
  for (const dir of createdDirs.splice(0)) {
    if (resolve(dir).startsWith(tmpRoot)) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('readLocalAgentHookFootprint', () => {
  it('detects every file created or changed by each registry and plugin installer on its own', async () => {
    for (const target of AGENT_HOOK_TARGETS) {
      const { home } = makeTempHome()
      if (target === 'zcode') {
        writeFile(join(home, '.zcode', 'cli', 'setting.json'), '{}\n')
      }
      const before = snapshotTree(home)
      await REGISTRY_INSTALLERS[target]()
      removeOrcaOwnFolders(home)
      const changed = listChangedFiles(home, before).filter(
        // Exempt Codex config.toml only while markerless [hooks.state] trust entries, and ZCode's backup only while the pre-seeded {}.
        ([rel, bytes]) =>
          !(
            target === 'codex' &&
            rel === join('.codex', 'config.toml') &&
            isMarkerlessCodexTrustToml(bytes, home)
          ) &&
          !(
            target === 'zcode' &&
            rel === join('.zcode', 'cli', 'setting.json.bak') &&
            bytes.toString('utf8') === '{}\n'
          )
      )
      expect(changed.length, `${target} left no agent-folder files`).toBeGreaterThan(0)
      for (const [rel, bytes] of changed) {
        const isolated = makeTempHome()
        writeFile(join(isolated.home, rel), bytes)
        expect(
          await readLocalAgentHookFootprint({ homeDir: isolated.home, env: isolated.env }),
          `${target}: ${rel}`
        ).toBe('present')
      }
      if (target === 'claude') {
        const parsed: unknown = JSON.parse(
          readFileSync(join(home, '.claude', 'settings.json'), 'utf8')
        )
        const statusLine =
          typeof parsed === 'object' && parsed !== null && 'statusLine' in parsed
            ? parsed.statusLine
            : undefined
        expect(statusLine).toBeDefined()
        const isolated = makeTempHome()
        writeFile(join(isolated.home, '.claude', 'settings.json'), JSON.stringify({ statusLine }))
        expect(
          await readLocalAgentHookFootprint({ homeDir: isolated.home, env: isolated.env }),
          'claude statusLine alone'
        ).toBe('present')
      }
    }

    for (const plugin of PLUGIN_AGENTS) {
      const { home } = makeTempHome()
      const before = snapshotTree(home)
      PLUGIN_INSTALLERS[plugin](home)
      removeOrcaOwnFolders(home)
      const changed = listChangedFiles(home, before)
      expect(changed.length, `${plugin} left no plugin files`).toBeGreaterThan(0)
      for (const [rel, bytes] of changed) {
        const isolated = makeTempHome()
        writeFile(join(isolated.home, rel), bytes)
        expect(
          await readLocalAgentHookFootprint({ homeDir: isolated.home, env: isolated.env }),
          `${plugin}: ${rel}`
        ).toBe('present')
      }
    }
  })

  it('finds a Pi extension configured only in launch settings', async () => {
    const { home, env } = makeTempHome()
    const dir = join(home, 'custom-pi')
    writeFile(join(dir, 'extensions', 'orca-titlebar-spinner.ts'), '')
    const launchSettings = { agentDefaultEnv: { pi: { PI_CODING_AGENT_DIR: dir } } }
    expect(await readLocalAgentHookFootprint({ homeDir: home, env, launchSettings })).toBe(
      'present'
    )

    const driveRel = collectFootprintCandidates('C:\\home', {}, 'win32', {
      agentDefaultEnv: { pi: { PI_CODING_AGENT_DIR: '\\agents\\pi' } }
    })
    expect(driveRel.hasInvalidOverride).toBe(true)
    const lowerWin = collectFootprintCandidates('C:\\home', {}, 'win32', {
      agentDefaultEnv: { pi: { pi_coding_agent_dir: 'C:\\custom' } }
    })
    expect(lowerWin.hasInvalidOverride).toBe(false)
    expect(
      lowerWin.fileProbes.some(
        (p) => p.path.includes('C:\\custom') && p.path.endsWith('orca-titlebar-spinner.ts')
      )
    ).toBe(true)
  })

  it('returns absent for non-Orca scripts outside agent-hooks, partial names, and clean startup files', async () => {
    const { home, env } = makeTempHome()
    const benignPs = Buffer.from('Write-Output "user-hook"', 'utf16le').toString('base64')
    writeFile(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        statusLine: { type: 'command', command: 'bash ~/.local/bin/claude-statusline.sh' },
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: 'node ~/.local/bin/claude-statusline.js' }] },
            { hooks: [{ type: 'command', command: 'python3 ~/bin/my-claude-hook.py' }] },
            { hooks: [{ type: 'command', command: 'echo my-orca-agent-status-widget' }] },
            { hooks: [{ type: 'command', command: `powershell -EncodedCommand ${benignPs}` }] }
          ]
        }
      })
    )
    writeFile(
      join(home, '.codex', 'config.toml'),
      [
        'model = "gpt-5"',
        '[hooks.state]',
        `"/home/user/.codex/hooks.json:stop:0:0" = { trusted_hash = "sha256:abc", enabled = true }`
      ].join('\n')
    )
    writeFile(
      join(home, '.hermes', 'config.yaml'),
      'plugins:\n  enabled:\n    - my-plugin\n    - my-orca-status-widget\n'
    )
    writeFile(join(home, '.config', 'opencode', 'tui.json'), '{"plugin":["my-tui-plugin"]}\n')
    writeFile(join(home, '.zshrc'), 'export PATH="$HOME/.local/bin:$PATH"\n')
    expect(await readLocalAgentHookFootprint({ homeDir: home, env })).toBe('absent')

    const read = () => readLocalAgentHookFootprint({ homeDir: home, env })
    if (process.platform !== 'win32') {
      env.XDG_CONFIG_HOME = join(home, 'config')
      for (const line of [
        'export XDG_CONFIG_HOME="$HOME/config"',
        'export XDG_CONFIG_HOME="$HOME/config/"',
        'export XDG_CONFIG_HOME="$HOME/.config"',
        '# export XDG_CONFIG_HOME="$HOME/other"'
      ]) {
        writeFile(join(home, '.zshrc'), `${line}\n`)
        expect(await read(), line).toBe('absent')
      }
      for (const line of [
        'export XDG_CONFIG_HOME="$HOME/other"',
        'export XDG_CONFIG_HOME="~/config"',
        'export XDG_CONFIG_HOME="$OTHER/config"',
        'export XDG_CONFIG_HOME="$(pwd)/config"',
        'export XDG_CONFIG_HOME="relative/config"'
      ]) {
        writeFile(join(home, '.zshrc'), `${line}\n`)
        expect(await read(), line).toBe('unknown')
      }
    }

    const relocated = join(home, 'shell-only-claude')
    writeFile(join(home, '.zshrc'), `export CLAUDE_CONFIG_DIR="${relocated}"\n`)
    writeFile(join(relocated, 'settings.json'), '{"command":"~/.orca/agent-hooks/claude-hook.sh"}')
    expect(await read()).toBe(process.platform === 'win32' ? 'absent' : 'unknown')
    env.CLAUDE_CONFIG_DIR = relocated
    expect(await read()).toBe('present')
  })

  it('returns absent for a clean home with empty startup files and no traces', async () => {
    const { home, env } = makeTempHome()
    writeFile(join(home, '.zshenv'), '')
    writeFile(join(home, '.bash_profile'), '')
    writeFile(join(home, '.config', 'fish', 'conf.d', 'empty.fish'), '')
    expect(await readLocalAgentHookFootprint({ homeDir: home, env })).toBe('absent')
  })

  it('skips POSIX shell startup files and fish conf.d on win32', async () => {
    const { home, env } = makeTempHome()
    const fishSnippetDir = join(home, '.config', 'fish', 'conf.d')
    writeFile(join(home, '.zshrc'), `export CLAUDE_CONFIG_DIR="${join(home, 'custom-claude')}"\n`)
    writeFile(join(fishSnippetDir, 'prompt.fish'), 'set -g fish_greeting\n')
    writeFile(join(fishSnippetDir, 'agents.fish'), 'set -gx PI_CODING_AGENT_DIR ~/custom-pi\n')
    env.APPDATA = ''
    env.LOCALAPPDATA = ''
    const read = () => readLocalAgentHookFootprint({ homeDir: home, env, platform: 'win32' })
    expect(await read()).toBe('absent')
    expect(state.openedDirs).not.toContain(fishSnippetDir)
    if (process.platform === 'win32') {
      env.JCODE_HOME = join(home, 'custom-jcode')
      writeFile(join(env.JCODE_HOME, 'config.toml'), '# BEGIN ORCA AGENT STATUS HOOKS')
      expect(await read()).toBe('present')
    }
  })

  it('returns unknown on damaged, over-cap, encoded-limit, relative-override, dangling-symlink, and timed-out inputs', async () => {
    const benignPs = Buffer.from('Write-Output "ok"', 'utf16le').toString('base64')
    const orcaPs = Buffer.from(
      "$p = Join-Path $env:USERPROFILE '.orca\\agent-hooks\\claude-hook.cmd'; & $p",
      'utf16le'
    ).toString('base64')
    const oversizedOrcaPs = Buffer.from(
      `'${' '.repeat(50_000)}'; '.orca\\agent-hooks\\claude-hook.cmd'`,
      'utf16le'
    ).toString('base64')

    const psStop = (...cmds: string[]) =>
      JSON.stringify({
        hooks: { Stop: cmds.map((c) => ({ command: `powershell -EncodedCommand ${c}` })) }
      })
    const cases: [string, (home: string, env: NodeJS.ProcessEnv) => void][] = [
      ['zero-byte', put('.codex/config.toml', '')],
      ['NUL-filled', put('.claude/settings.json', Buffer.alloc(64))],
      [
        'short-read',
        (h) => {
          const p = join(h, '.claude', 'settings.json')
          writeFile(p, '{"theme":"dark"}\n')
          state.shortReadPath = p
        }
      ],
      ['invalid-utf8', put('.kimi-code/config.toml', Buffer.from([0x7b, 0xff, 0xfe]))],
      ['over-1MiB-cap', put('.cursor/hooks.json', Buffer.alloc(1024 * 1024 + 1, 0x20))],
      [
        'non-regular-dir',
        (h) => mkdirSync(join(h, '.gemini', 'settings.json'), { recursive: true })
      ],
      ['undecodable-encoded-command', put('.claude/settings.json', psStop('!!!bad!!!'))],
      [
        'over-16-encoded-commands',
        put('.claude/settings.json', psStop(...Array<string>(16).fill(benignPs), orcaPs))
      ],
      ['encoded-payload-over-64KiB', put('.claude/settings.json', psStop(oversizedOrcaPs))],
      [
        'dir-over-64-entries',
        (h) => {
          const dir = join(h, '.kiro', 'agents')
          mkdirSync(dir, { recursive: true })
          for (let i = 0; i < 65; i++) {
            writeFile(join(dir, `agent-${i}.json`), '{"hooks":{}}')
          }
        }
      ],
      ['relative-JCODE_HOME', (_h, e) => (e.JCODE_HOME = 'local-jcode')],
      ['relative-KIMI_CODE_HOME', (_h, e) => (e.KIMI_CODE_HOME = 'local-kimi')],
      ['relative-DSH_HOME', (_h, e) => (e.DSH_HOME = './local-dsh')],
      ['relative-COPILOT_HOME', (_h, e) => (e.COPILOT_HOME = 'local-copilot')],
      ['relative-XDG_CONFIG_HOME', (_h, e) => (e.XDG_CONFIG_HOME = 'local-xdg')],
      ['relative-PI_CODING_AGENT_DIR', (_h, e) => (e.PI_CODING_AGENT_DIR = 'local-pi')],
      ['overlong-pi-home', (h, e) => (e.PI_CODING_AGENT_DIR = join(h, 'p'.repeat(32769)))]
    ]

    if (process.platform !== 'win32') {
      cases.push(
        ['relocated-zsh', put('.zshenv', 'ZDOTDIR="$HOME/.config/zsh"')],
        [
          'quoted-tilde-zdotdir',
          (h) => {
            writeFile(join(h, '.zshenv'), 'ZDOTDIR="~"\n')
            writeFile(join(h, '~', '.zshrc'), 'export PI_CODING_AGENT_DIR="$HOME/pirelocated"\n')
            writeFile(join(h, 'pirelocated', 'extensions', 'orca-titlebar-spinner.ts'), '')
          }
        ],
        [
          'startup-var-line-cap',
          put('.zshenv', Array.from({ length: 100 }, () => 'ZDOTDIR="$HOME"').join('\n'))
        ],
        [
          'fish-conf.d-unset-agent-home-var',
          put('.config/fish/conf.d/agents.fish', 'set -gx PI_CODING_AGENT_DIR ~/custom-pi\n')
        ],
        ['damaged-startup-file', put('.zshenv', Buffer.from([0x7b, 0xff, 0xfe]))]
      )
      cases.push([
        'dangling-symlink',
        (h) => {
          mkdirSync(join(h, '.claude'), { recursive: true })
          symlinkSync(join(h, '.claude', 'missing.json'), join(h, '.claude', 'settings.json'))
        }
      ])
      if (process.getuid?.() !== 0) {
        cases.push([
          'unreadable',
          (h) => {
            const p = join(h, '.claude', 'settings.json')
            writeFile(p, '{"theme":"dark"}\n')
            chmodSync(p, 0o000)
            chmodRestore.push(p)
          }
        ])
      }
    }

    for (const [label, seed] of cases) {
      const { home, env } = makeTempHome()
      state.shortReadPath = ''
      seed(home, env)
      expect(await readLocalAgentHookFootprint({ homeDir: home, env }), label).toBe('unknown')
    }

    const invalid = ['\\agents\\jcode', 'C:agents\\jcode', '//server', '\\\\server', '//server/']
    const valid = ['C:\\agents\\jcode', '\\\\server\\share', '\\\\server\\share\\jcode']
    for (const value of [...invalid, ...valid]) {
      const plan = collectFootprintCandidates('C:\\home', { JCODE_HOME: value }, 'win32')
      expect(plan.hasInvalidOverride, value).toBe(invalid.includes(value))
    }

    // Deadline fires on stalled I/O and cooperative post-await abort stops further filesystem work.
    const claudeHookJson =
      '{"hooks":{"Stop":[{"command":"/bin/sh ~/.orca/agent-hooks/claude-hook.sh"}]}}\n'
    const deferred = () => {
      let resolve!: () => void
      return { promise: new Promise<void>((r) => (resolve = r)), resolve }
    }
    const stallOps: readonly StallOp[] =
      process.platform === 'win32' ? ['lstat'] : ['lstat', 'realpath']
    for (const op of stallOps) {
      const { home, env } = makeTempHome()
      const claudeSettings = join(home, '.claude', 'settings.json')
      if (process.platform !== 'win32') {
        const actual = join(home, 'dotfiles', 'actual.json')
        writeFile(actual, claudeHookJson)
        mkdirSync(join(home, '.claude'), { recursive: true })
        symlinkSync(actual, claudeSettings)
      } else {
        writeFile(claudeSettings, claudeHookJson)
      }
      writeFile(
        join(home, '.cursor', 'hooks.json'),
        '{"hooks":{"Stop":[{"command":"/bin/sh ~/.orca/agent-hooks/cursor-hook.sh"}]}}\n'
      )
      writeFile(join(home, '.kiro', 'agents', 'a1.json'), '{"hooks":{}}\n')
      const [hit, gate, done] = [deferred(), deferred(), deferred()]
      state.stall = {
        op,
        path: claudeSettings,
        gate: gate.promise,
        onHit: hit.resolve,
        onDone: done.resolve
      }
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const pending = readLocalAgentHookFootprint({ homeDir: home, env })
      await hit.promise
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await pending, `deadline (${op})`).toBe('unknown')
      const atAbort = [state.lstatCalls, state.realpathCalls, state.openCalls, state.opendirCalls]
      vi.useRealTimers()
      gate.resolve()
      await done.promise
      await new Promise<void>((r) => setImmediate(r))
      expect(state.realpathCalls, `no realpath after abort (${op})`).toBe(atAbort[1])
      expect(state.openCalls, `no open after abort (${op})`).toBe(atAbort[2])
      expect(state.lstatCalls, `no further lstat after abort (${op})`).toBe(atAbort[0])
      expect(state.opendirCalls, `no opendir after abort (${op})`).toBe(atAbort[3])
    }
  })

  it('returns present for backups, symlinks, legacy paths, and raw-text edge cases', async () => {
    const encodedPs = Buffer.from(
      "$scriptPath = Join-Path $env:USERPROFILE '.orca\\agent-hooks\\claude-hook.cmd'; & $scriptPath",
      'utf16le'
    ).toString('base64')
    const stopCmd = (command: string) => JSON.stringify({ hooks: { Stop: [{ command }] } })
    const claudeCmd = '/bin/sh ~/.orca/agent-hooks/claude-hook.sh'
    const cursorCmd = '/bin/sh ~/.orca/agent-hooks/cursor-hook.sh'
    const staticCases: [string, string, string | Buffer][] = [
      [
        'nested hook with wrong value types and duplicate keys',
        '.claude/settings.json',
        '{"hooks":{"Stop":[{"hooks":[{"command":"echo user","timeout":{},"hooks":[{"command":"/bin/sh ~/.orca/agent-hooks/claude-hook.sh"}]}]}]},"hooks":{}}'
      ],
      [
        'Windows wrapper script name',
        '.cursor/hooks.json',
        '{"hooks":{"beforeSubmitPrompt":[{"command":"cursor-before-submit-prompt-hook.cmd"}]}}'
      ],
      [
        'case variants and app-data agent-hooks path',
        '.codex/hooks.json',
        '{"hooks":{"Stop":[{"Command":"/BIN/SH \\"/USERS/U/LIBRARY/APPLICATION SUPPORT/ORCA/AGENT-HOOKS/CODEX-HOOK.SH\\""}]}}'
      ],
      [
        'Windows JSON-escaped orca-dev-wt agent-hooks path',
        '.codex/hooks.json',
        stopCmd('C:\\Users\\u\\AppData\\Roaming\\orca-dev-wt\\wt1\\agent-hooks\\codex-hook.cmd')
      ],
      [
        'Hermes profile config.yaml without plugin dir',
        '.hermes/profiles/work/config.yaml',
        'plugins:\n  enabled:\n    - orca-status\n'
      ],
      [
        'Kiro agent list hook with capitalized trigger',
        '.kiro/agents/custom.json',
        '{"hooks":[{"trigger":"Stop","action":{"type":"command","command":"/home/u/.orca/agent-hooks/kiro-hook.sh"}}]}'
      ],
      [
        'DSH patch truncated after opening marker',
        '.dsh/cordis.patch.yml',
        '# >>> orca-managed-dsh-hooks (managed by Orca; do not edit) >>>\n'
      ],
      [
        'Grok symlink-cleanup marker alone',
        '.grok/hooks/orca-status.json.orca-cleaned-symlink',
        '{}'
      ],
      ['NUL-filled Amp plugin file', '.config/amp/plugins/orca-agent-status.ts', Buffer.alloc(32)],
      [
        'encoded PowerShell command',
        '.claude/settings.json',
        stopCmd(`powershell.exe -NoProfile -EncodedCommand ${encodedPs}`)
      ],
      [
        'rolling .bak sibling of shared config alone',
        '.claude/settings.json.bak',
        stopCmd(claudeCmd)
      ],
      [
        'Windows JSON-escaped relocated profile agent-hooks path',
        '.cursor/hooks.json',
        stopCmd('C:\\Profiles\\qa-profile\\agent-hooks\\cursor-hook.cmd')
      ],
      [
        'Windows claude-hook-impl.cmd under agent-hooks',
        '.claude/settings.json',
        stopCmd('C:\\Users\\u\\.orca\\agent-hooks\\claude-hook-impl.cmd')
      ],
      [
        'Windows antigravity-hook-post.cjs under agent-hooks',
        '.gemini/config/hooks.json',
        stopCmd('node C:\\Users\\u\\.orca\\agent-hooks\\antigravity-hook-post.cjs')
      ],
      // Personal folders literally named agent-hooks read present; a rare wrong present is accepted.
      [
        'personal agent-hooks folder path',
        '.claude/settings.json',
        '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"/bin/sh /home/u/src/orca/agent-hooks/notify.sh"}]}]}}'
      ],
      [
        'Orca-named .bak sibling alone',
        '.codex/orca-agent-status.config.toml.bak',
        '# BEGIN ORCA AGENT STATUS HOOKS\n'
      ]
    ]
    const table: [string, (home: string) => void][] = [
      ...staticCases.map(([label, rel, data]): [string, (home: string) => void] => [
        label,
        put(rel, data)
      ]),
      [
        'invalid UTF-8 config does not block later present config',
        (h) => {
          writeFile(join(h, '.claude', 'settings.json'), Buffer.from([0x7b, 0xff, 0xfe]))
          writeFile(join(h, '.cursor', 'hooks.json'), stopCmd(cursorCmd))
        }
      ]
    ]

    if (process.platform !== 'win32') {
      for (const [label, targetData] of [
        ['symlinked shared config with marker only in resolved target .bak', '{"theme":"dark"}\n'],
        [
          'symlinked shared config with invalid UTF-8 target still checks resolved target .bak',
          Buffer.from([0x7b, 0xff, 0xfe])
        ]
      ] as const) {
        table.push([
          label,
          (h) => {
            const target = join(h, 'dotfiles', 'actual.json')
            writeFile(target, targetData)
            writeFile(`${target}.bak`, `${stopCmd(claudeCmd)}\n`)
            mkdirSync(join(h, '.claude'), { recursive: true })
            symlinkSync(target, join(h, '.claude', 'settings.json'))
          }
        ])
      }
    }

    const kiroV3Hooks = buildKiroStandaloneHooksFile('echo ok').hooks
    const v3SessionEntries = (Array.isArray(kiroV3Hooks) ? kiroV3Hooks : []).filter(
      (entry): entry is Record<string, unknown> =>
        typeof entry === 'object' &&
        entry !== null &&
        'trigger' in entry &&
        (entry.trigger === 'SessionStart' || entry.trigger === 'SessionEnd')
    )
    expect(v3SessionEntries).toHaveLength(2)
    for (const entry of v3SessionEntries) {
      table.push([
        `Kiro V3 generated hook (${String(entry.trigger)})`,
        put('.kiro/agents/custom.json', JSON.stringify({ hooks: [entry] }))
      ])
    }

    for (const [label, seed] of table) {
      const { home, env } = makeTempHome()
      seed(home)
      expect(await readLocalAgentHookFootprint({ homeDir: home, env }), label).toBe('present')
    }
  })

  it('changes nothing on disk', async () => {
    const { home, env } = makeTempHome()
    writeFile(join(home, '.claude', 'settings.json'), '{"theme":"dark"}\n')
    writeFile(join(home, '.codex', 'config.toml'), 'model = "gpt-5"\n')
    writeFile(join(home, '.hermes', 'profiles', 'p1', 'config.yaml'), 'plugins:\n  enabled: []\n')
    writeFile(join(home, '.kiro', 'agents', 'a1.json'), '{"hooks":{}}\n')
    if (process.platform !== 'win32') {
      symlinkSync(join(home, '.claude', 'settings.json'), join(home, '.cursor-link'))
    }
    const before = snapshotTree(home)
    expect(await readLocalAgentHookFootprint({ homeDir: home, env })).toBe('absent')
    expect(snapshotTree(home)).toEqual(before)
  })
})
