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
import * as agyGate from '../../../shared/shell/launch/agents/agy-shell-function'
import { AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

type StallOp = 'lstat' | 'realpath'
type StallState = {
  op: StallOp
  path: string
  gate: Promise<void>
  onHit: () => void
  onDone: () => void
}
type MockState = {
  home: string
  rotateOnOpen?: string
  shortReadPath: string
  stall: StallState | null
  fsCalls: number
  dirListCalls: number
}

const { state, resetState } = vi.hoisted(() => {
  const fresh = (): MockState => ({
    home: '',
    rotateOnOpen: undefined,
    shortReadPath: '',
    stall: null,
    fsCalls: 0,
    dirListCalls: 0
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
  const wrap = <F extends (...args: never[]) => unknown>(fn: F, op?: StallOp | 'list'): F =>
    new Proxy(fn, {
      async apply(target, thisArg, argArray) {
        state.fsCalls++
        if (op === 'list') {
          state.dirListCalls++
        }
        const result: unknown = await Reflect.apply(target, thisArg, argArray)
        if (
          op &&
          op !== 'list' &&
          state.stall?.op === op &&
          String(argArray[0]) === state.stall.path
        ) {
          const { gate, onHit, onDone } = state.stall
          state.stall = null
          onHit()
          await gate
          onDone()
        }
        return result
      }
    })
  const open: typeof actual.open = async (path, ...rest) => {
    state.fsCalls++
    if (path === state.rotateOnOpen) {
      await actual.rename(path, `${path}.bak`)
      await actual.writeFile(path, '{}')
    }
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
  return {
    ...actual,
    lstat: wrap(actual.lstat, 'lstat'),
    realpath: wrap(actual.realpath, 'realpath'),
    opendir: wrap(actual.opendir, 'list'),
    readdir: wrap(actual.readdir, 'list'),
    open
  }
})

import { reconcileRealHomeCodexHookEntries } from '../../codex/hooks/reconciliation/codex-real-home-hook-install'
import { openCode2HookService, openCodeHookService } from '../../opencode/status-hooks/hook-service'
import { piTitlebarExtensionService } from '../../pi/managed-extensions/titlebar-extension-service'
import { collectFootprintCandidates } from './local-agent-hook-footprint-candidates'
import {
  readLocalAgentHookFootprint,
  type LocalAgentHookFootprintOptions
} from './local-agent-hook-footprint'
import { MANAGED_AGENT_HOOK_INSTALLERS } from './managed-agent-hook-registry'

const CLEARED_ENV_KEYS =
  'CLAUDE_CONFIG_DIR CODEX_HOME ORCA_CODEX_HOME QWEN_HOME QWEN_CONFIG_DIR QWEN_CLI_HOME QODER_CONFIG_DIR QODER_CLI_HOME QODERCN_CONFIG_DIR QODERCN_CLI_HOME FACTORY_HOME_OVERRIDE GROK_HOME COPILOT_HOME HERMES_HOME KIRO_HOME KIMI_CODE_HOME JCODE_HOME DSH_HOME ZCODE_CLI_SETTINGS_FILE XDG_CONFIG_HOME PI_CODING_AGENT_DIR PRIME_AGENT_CODING_AGENT_DIR PI_CONFIG_DIR'.split(
    ' '
  )
const CLAUDE_CMD = '/bin/sh ~/.orca/agent-hooks/claude-hook.sh'
const ps64 = (script: string): string => Buffer.from(script, 'utf16le').toString('base64')
const stopCmd = (command: string): string => JSON.stringify({ hooks: { Stop: [{ command }] } })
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
    ...Object.fromEntries(CLEARED_ENV_KEYS.map((key) => [key, ''])),
    HOME: home,
    USERPROFILE: home,
    SHELL: '/bin/zsh',
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    ORCA_USER_DATA_PATH: join(home, 'userData')
  }
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      vi.stubEnv(key, value)
    }
  }
  return { home, env }
}

const writeFile = (filePath: string, content: string | Buffer): void => {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, content)
}
const put = (rel: string, data: string | Buffer) => (h: string) => writeFile(join(h, rel), data)
const linkFile = (target: string, link: string): void => {
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(target, link)
}

function snapshotTree(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name)
      const rel = relative(root, full)
      const info = lstatSync(full)
      out[rel] = info.isSymbolicLink()
        ? `symlink:${info.mode}`
        : info.isDirectory()
          ? `dir:${info.mode}`
          : `file:${info.mode}:${info.size}:${readFileSync(full).toString('base64')}`
      if (info.isDirectory() && !info.isSymbolicLink()) {
        walk(full)
      }
    }
  }
  walk(root)
  return out
}

const PLUGIN_INSTALLERS: [string, (home: string) => unknown][] = [
  ['opencode', () => openCodeHookService.buildPtyEnv('test-pty')],
  ['opencode2', () => openCode2HookService.buildPtyEnv('test-pty')],
  ...(['pi', 'omp', 'prime-agent'] as const).map((agent): [string, (home: string) => unknown] => [
    agent,
    (h) =>
      piTitlebarExtensionService.installManagedExtensions(
        join(h, agent === 'prime-agent' ? '.prime' : `.${agent}`, 'agent'),
        agent
      )
  ])
]

const CODEX_TRUST_LINE_RE =
  /^\[hooks\.state(?:\.(?:"[^"]+"|'[^']+'))?\]$|^"[^"]+" = \{ trusted_hash = "sha256:[0-9a-f]+", enabled = (?:true|false) \}$|^trusted_hash = "sha256:[0-9a-f]+"$|^enabled = (?:true|false)$/

function isMarkerlessCodexTrustToml(bytes: Buffer, home: string): boolean {
  const text = bytes.toString('utf8').replaceAll(home, '<HOME>')
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  return (
    !/orca|agent-hooks/i.test(text) &&
    lines.length > 1 &&
    lines[0].startsWith('[hooks.state') &&
    text.includes('trusted_hash = "sha256:') &&
    lines.every((l) => CODEX_TRUST_LINE_RE.test(l))
  )
}

async function expectIsolatedPresent(
  label: string,
  rel: string,
  data: string | Buffer
): Promise<void> {
  const isolated = makeTempHome()
  writeFile(join(isolated.home, rel), data)
  expect(
    await readLocalAgentHookFootprint({ homeDir: isolated.home, env: isolated.env }),
    label
  ).toBe('present')
}

let gateSpy: { mockRestore(): void } | undefined

afterEach(() => {
  gateSpy?.mockRestore()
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
  it('finds the first backup created as a listed agent file opens', async () => {
    const { home, env } = makeTempHome()
    const path = join(home, '.kiro', 'agents', 'custom.json')
    writeFile(
      path,
      '{"hooks":[{"name":"orca-agent-status-SessionStart","action":{"command":"echo ok"}}]}'
    )
    state.rotateOnOpen = path
    expect(await readLocalAgentHookFootprint({ homeDir: home, env, platform: 'linux' })).toBe(
      'present'
    )
    expect(readFileSync(path, 'utf8')).toBe('{}')
  })

  it('detects every file created or changed by each registry and plugin installer on its own', async () => {
    gateSpy = vi.spyOn(agyGate, 'agyProfileRoutingEnabled').mockReturnValue(false)
    const registryMap = new Map<string, (typeof MANAGED_AGENT_HOOK_INSTALLERS)[number][1]>(
      MANAGED_AGENT_HOOK_INSTALLERS
    )
    const installers: [string, (home: string) => unknown][] = [
      ...AGENT_HOOK_TARGETS.map((target): [string, (home: string) => unknown] => [
        target,
        () =>
          target === 'codex'
            ? reconcileRealHomeCodexHookEntries({
                hashes: null,
                isEnabled: () => true,
                convertOlderForms: true
              })
            : registryMap.get(target)?.({ userInitiated: true })
      ]),
      ...PLUGIN_INSTALLERS
    ]
    for (const [name, install] of installers) {
      const { home } = makeTempHome()
      if (name === 'zcode') {
        writeFile(join(home, '.zcode', 'cli', 'setting.json'), '{}\n')
      }
      const before = snapshotTree(home)
      await install(home)
      for (const rel of ['.orca', 'userData', join('.config', 'orca')]) {
        rmSync(join(home, rel), { recursive: true, force: true })
      }
      const changed = Object.entries(snapshotTree(home))
        .filter(([rel, sig]) => sig.startsWith('file:') && before[rel] !== sig)
        .map(([rel]): [string, Buffer] => [rel, readFileSync(join(home, rel))])
        .filter(
          // Exempt Codex config.toml only while markerless [hooks.state] trust entries, and ZCode's backup only while the pre-seeded {}.
          ([rel, bytes]) =>
            !(
              name === 'codex' &&
              rel === join('.codex', 'config.toml') &&
              isMarkerlessCodexTrustToml(bytes, home)
            ) &&
            !(
              name === 'zcode' &&
              rel === join('.zcode', 'cli', 'setting.json.bak') &&
              bytes.toString('utf8') === '{}\n'
            )
        )
      expect(changed.length, `${name} left no agent-folder files`).toBeGreaterThan(0)
      for (const [rel, bytes] of changed) {
        await expectIsolatedPresent(`${name}: ${rel}`, rel, bytes)
      }
      if (name === 'claude') {
        const parsed: unknown = JSON.parse(
          readFileSync(join(home, '.claude', 'settings.json'), 'utf8')
        )
        const statusLine =
          typeof parsed === 'object' && parsed !== null && 'statusLine' in parsed
            ? parsed.statusLine
            : undefined
        expect(statusLine).toBeDefined()
        await expectIsolatedPresent(
          'claude statusLine alone',
          '.claude/settings.json',
          JSON.stringify({ statusLine })
        )
      }
    }
  })

  it('returns absent for clean homes, empty startup files, non-Orca configs, and win32 shell files', async () => {
    const clean = makeTempHome()
    for (const rel of ['.zshenv', '.bash_profile', '.config/fish/conf.d/empty.fish']) {
      writeFile(join(clean.home, rel), '')
    }
    expect(await readLocalAgentHookFootprint({ homeDir: clean.home, env: clean.env })).toBe(
      'absent'
    )

    const { home, env } = makeTempHome()
    const benignPs = ps64('Write-Output "user-hook"')
    writeFile(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        statusLine: { type: 'command', command: 'bash ~/.local/bin/claude-statusline.sh' },
        hooks: {
          Stop: [
            { command: 'echo my-orca-agent-status-widget' },
            { command: `powershell -EncodedCommand ${benignPs}` }
          ]
        }
      })
    )
    writeFile(
      join(home, '.codex', 'config.toml'),
      'model = "gpt-5"\n[hooks.state]\n"/u/.codex/hooks.json:stop:0:0" = { trusted_hash = "sha256:abc", enabled = true }\n'
    )
    writeFile(
      join(home, '.hermes', 'config.yaml'),
      'plugins:\n  enabled:\n    - my-orca-status-widget\n'
    )
    writeFile(join(home, '.config', 'opencode', 'tui.json'), '{"plugin":["my-tui-plugin"]}\n')
    writeFile(join(home, '.zshrc'), 'export PATH="$HOME/.local/bin:$PATH"\n')
    expect(await readLocalAgentHookFootprint({ homeDir: home, env })).toBe('absent')

    // On win32, POSIX shell startup files and fish conf.d are skipped.
    const win = makeTempHome()
    writeFile(join(win.home, '.zshrc'), `export CLAUDE_CONFIG_DIR="${join(win.home, 'custom')}"\n`)
    writeFile(
      join(win.home, '.config', 'fish', 'conf.d', 'agents.fish'),
      'set -gx PI_CODING_AGENT_DIR ~/pi\n'
    )
    win.env.APPDATA = ''
    win.env.LOCALAPPDATA = ''
    const readWin = () =>
      readLocalAgentHookFootprint({ homeDir: win.home, env: win.env, platform: 'win32' })
    expect(await readWin()).toBe('absent')
    if (process.platform === 'win32') {
      win.env.JCODE_HOME = join(win.home, 'custom-jcode')
      writeFile(join(win.env.JCODE_HOME, 'config.toml'), '# BEGIN ORCA AGENT STATUS HOOKS')
      expect(await readWin()).toBe('present')
    }
  })

  it('returns unknown on damaged, bounded, invalid-override, startup-var, symlink, and timed-out inputs', async () => {
    const benignPs = ps64('Write-Output "ok"')
    const orcaPs = ps64(
      "$p = Join-Path $env:USERPROFILE '.orca\\agent-hooks\\claude-hook.cmd'; & $p"
    )
    const oversizedPs = ps64(`'${' '.repeat(50_000)}'; '.orca\\agent-hooks\\claude-hook.cmd'`)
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
      ['encoded-payload-over-64KiB', put('.claude/settings.json', psStop(oversizedPs))],
      [
        'dir-over-64-entries',
        (h) => {
          for (let i = 0; i < 65; i++) {
            writeFile(join(h, '.kiro', 'agents', `agent-${i}.json`), '{"hooks":{}}')
          }
        }
      ],
      ['relative-JCODE_HOME', (_h, e) => (e.JCODE_HOME = 'local-jcode')],
      ['relative-XDG_CONFIG_HOME', (_h, e) => (e.XDG_CONFIG_HOME = 'local-xdg')],
      ['relative-XDG_DATA_HOME', (_h, e) => (e.XDG_DATA_HOME = 'relative')],
      ['overlong-pi-home', (h, e) => (e.PI_CODING_AGENT_DIR = join(h, 'p'.repeat(32769)))]
    ]

    if (process.platform !== 'win32') {
      cases.push(
        ['relocated-zsh', put('.zshenv', 'ZDOTDIR="$HOME/.config/zsh"')],
        ['parent-component-ZDOTDIR', (h, e) => (e.ZDOTDIR = `${h}/pivot/..`)],
        ['leading-space-ZDOTDIR', (h, e) => (e.ZDOTDIR = ` ${h}`)],
        ['relative-HOME', (_h, e) => (e.HOME = 'relative')],
        ['non-absolute-ZDOTDIR', (_h, e) => (e.ZDOTDIR = '~')],
        [
          'fish-conf.d-var',
          put('.config/fish/conf.d/agents.fish', 'set -gx PI_CODING_AGENT_DIR ~/pi\n')
        ],
        ['damaged-startup-file', put('.zshenv', Buffer.from([0x7b, 0xff, 0xfe]))],
        [
          'dangling-symlink',
          (h) => linkFile(join(h, '.claude', 'missing.json'), join(h, '.claude', 'settings.json'))
        ]
      )
      for (const line of [
        '# export XDG_CONFIG_HOME="$HOME/other"',
        'true;PI_CODING_\\\nAGENT_DIR=/alt',
        'HOME="$HOME/alt"',
        'X=1 set -gx HOME /alt',
        'echo "${HOME:=/alt}"'
      ]) {
        cases.push([`startup:${line}`, put('.zshrc', `${line}\n`)])
      }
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

    const invalid = [
      '\\agents\\jcode',
      'C:agents\\jcode',
      '\\\\server',
      '//server/',
      'C:\\home\\..\\jcode'
    ]
    for (const value of [...invalid, 'C:\\agents\\jcode', '\\\\server\\share\\jcode']) {
      expect(
        collectFootprintCandidates('C:\\home', { JCODE_HOME: value }, 'win32').hasInvalidOverride,
        value
      ).toBe(invalid.includes(value))
    }
    expect(
      collectFootprintCandidates('C:\\home', {}, 'win32', {
        agentDefaultEnv: { pi: { PI_CODING_AGENT_DIR: '\\agents\\pi' } }
      }).hasInvalidOverride
    ).toBe(true)
    const lowerWin = collectFootprintCandidates('C:\\home', {}, 'win32', {
      agentDefaultEnv: { pi: { pi_coding_agent_dir: 'C:\\custom' } }
    })
    expect(lowerWin.hasInvalidOverride).toBe(false)
    expect(
      lowerWin.fileProbes.some(
        (p) => p.path.includes('C:\\custom') && p.path.endsWith('orca-titlebar-spinner.ts')
      )
    ).toBe(true)

    // Deadline fires on stalled I/O and cooperative post-await abort stops further filesystem work.
    const deferred = () => {
      let res!: () => void
      return { promise: new Promise<void>((r) => (res = r)), resolve: res }
    }
    const stallOps: readonly StallOp[] =
      process.platform === 'win32' ? ['lstat'] : ['lstat', 'realpath']
    for (const op of stallOps) {
      const { home, env } = makeTempHome()
      const claudeSettings = join(home, '.claude', 'settings.json')
      if (process.platform !== 'win32') {
        const actual = join(home, 'dotfiles', 'actual.json')
        writeFile(actual, stopCmd(CLAUDE_CMD))
        linkFile(actual, claudeSettings)
      } else {
        writeFile(claudeSettings, stopCmd(CLAUDE_CMD))
      }
      // A second managed marker would legitimately finish the concurrent scan before the deadline.
      writeFile(join(home, '.cursor', 'hooks.json'), '{"hooks":{}}')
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
      const atAbort = state.fsCalls
      vi.useRealTimers()
      gate.resolve()
      await done.promise
      await new Promise<void>((r) => setImmediate(r))
      expect(state.fsCalls, `no further fs calls after abort (${op})`).toBe(atAbort)
    }
  })

  it('finds a marker rotated into the backup as the primary opens', async () => {
    const { home, env } = makeTempHome()
    const path = join(home, '.claude', 'settings.json')
    writeFile(path, stopCmd(CLAUDE_CMD))
    state.rotateOnOpen = path
    expect(await readLocalAgentHookFootprint({ homeDir: home, env })).toBe('present')
    expect(readFileSync(path, 'utf8')).toBe('{}')
  })

  it('returns present for backups, symlinks, launch settings, and raw-text edge cases', async () => {
    const encodedPs = ps64(
      "$p = Join-Path $env:USERPROFILE '.orca\\agent-hooks\\claude-hook.cmd'; & $p"
    )
    const staticCases: [string, string, string | Buffer][] = [
      [
        'nested duplicate-key hook',
        '.claude/settings.json',
        '{"hooks":{"Stop":[{"hooks":[{"timeout":{},"hooks":[{"command":"~/.orca/agent-hooks/claude-hook.sh"}]}]}]},"hooks":{}}'
      ],
      ['win wrapper name', '.cursor/hooks.json', stopCmd('cursor-before-submit-prompt-hook.cmd')],
      [
        'uppercase app-data path',
        '.codex/hooks.json',
        '{"hooks":{"Stop":[{"Command":"/USERS/U/APPLICATION SUPPORT/ORCA/AGENT-HOOKS/CODEX-HOOK.SH"}]}}'
      ],
      [
        'win escaped agent-hooks',
        '.codex/hooks.json',
        stopCmd('C:\\Users\\u\\AppData\\Roaming\\orca-dev-wt\\wt1\\agent-hooks\\codex-hook.cmd')
      ],
      [
        'truncated dsh marker',
        '.dsh/cordis.patch.yml',
        '# >>> orca-managed-dsh-hooks (managed by Orca; do not edit) >>>\n'
      ],
      ['grok cleanup marker', '.grok/hooks/orca-status.json.orca-cleaned-symlink', '{}'],
      ['nul amp plugin', '.config/amp/plugins/orca-agent-status.ts', Buffer.alloc(32)],
      [
        'encoded ps',
        '.claude/settings.json',
        stopCmd(`powershell.exe -NoProfile -EncodedCommand ${encodedPs}`)
      ],
      ['shared config .bak', '.claude/settings.json.bak', stopCmd(CLAUDE_CMD)],
      [
        'orca-named .bak',
        '.codex/orca-agent-status.config.toml.bak',
        '# BEGIN ORCA AGENT STATUS HOOKS\n'
      ]
    ]
    if (process.platform !== 'win32') {
      staticCases.push(
        [
          'hermes profile yaml',
          '.hermes/profiles/work/config.yaml',
          'plugins:\n  enabled:\n    - orca-status\n'
        ],
        [
          'kiro list hook',
          '.kiro/agents/custom.json',
          '{"hooks":[{"trigger":"Stop","action":{"command":"/home/u/.orca/agent-hooks/kiro-hook.sh"}}]}'
        ],
        [
          'kiro v3 hook name',
          '.kiro/agents/custom.json',
          '{"hooks":[{"name":"orca-agent-status-SessionStart","action":{"command":"echo ok"}}]}'
        ]
      )
    }
    const table: [
      string,
      (
        home: string,
        env: NodeJS.ProcessEnv
      ) => LocalAgentHookFootprintOptions['launchSettings'] | void
    ][] = [
      ...staticCases.map(([label, rel, data]): [string, (home: string) => void] => [
        label,
        put(rel, data)
      ]),
      [
        'pi launch settings',
        (h) => {
          const dir = join(h, 'custom-pi')
          writeFile(join(dir, 'extensions', 'orca-titlebar-spinner.ts'), '')
          return { agentDefaultEnv: { pi: { PI_CODING_AGENT_DIR: dir } } }
        }
      ],
      [
        'relocated CLAUDE_CONFIG_DIR',
        (h, e) => {
          const relocated = join(h, 'relocated-claude')
          writeFile(join(relocated, 'settings.json'), stopCmd(CLAUDE_CMD))
          e.CLAUDE_CONFIG_DIR = relocated
        }
      ],
      [
        'invalid utf8 does not block later present',
        (h) => {
          writeFile(join(h, '.claude', 'settings.json'), Buffer.from([0x7b, 0xff, 0xfe]))
          writeFile(
            join(h, '.cursor', 'hooks.json'),
            stopCmd('/bin/sh ~/.orca/agent-hooks/cursor-hook.sh')
          )
        }
      ]
    ]

    if (process.platform !== 'win32') {
      for (const [label, targetData] of [
        ['symlinked target .bak', '{"theme":"dark"}\n'],
        ['symlinked invalid-utf8 target .bak', Buffer.from([0x7b, 0xff, 0xfe])]
      ] as const) {
        table.push([
          label,
          (h) => {
            const target = join(h, 'dotfiles', 'actual.json')
            writeFile(target, targetData)
            writeFile(`${target}.bak`, `${stopCmd(CLAUDE_CMD)}\n`)
            linkFile(target, join(h, '.claude', 'settings.json'))
          }
        ])
      }
    }

    for (const [label, seed] of table) {
      const { home, env } = makeTempHome()
      const launchSettings = seed(home, env) ?? undefined
      expect(await readLocalAgentHookFootprint({ homeDir: home, env, launchSettings }), label).toBe(
        'present'
      )
    }
  })

  it('treats existing Kiro agents and Hermes profiles folders as unknown on win32 without listing them', async () => {
    const cases: readonly [string, string, string][] = [
      ['kiro agents', join('.kiro', 'agents', 'a1.json'), '{"hooks":{}}\n'],
      [
        'hermes profiles',
        join('.hermes', 'profiles', 'p1', 'config.yaml'),
        'plugins:\n  enabled: []\n'
      ]
    ]
    for (const [label, rel, content] of cases) {
      const { home, env } = makeTempHome()
      env.APPDATA = ''
      env.LOCALAPPDATA = ''
      writeFile(join(home, rel), content)
      state.dirListCalls = 0
      expect(
        await readLocalAgentHookFootprint({ homeDir: home, env, platform: 'win32' }),
        label
      ).toBe('unknown')
      expect(state.dirListCalls, `${label}: no directory listing`).toBe(0)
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
    expect(await readLocalAgentHookFootprint({ homeDir: home, env })).toBe(
      process.platform === 'win32' ? 'unknown' : 'absent'
    )
    expect(snapshotTree(home)).toEqual(before)
  })
})
