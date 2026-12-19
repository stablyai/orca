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

const state = vi.hoisted(
  (): { home: string; shortReadPath: string; blockLstat: Promise<void> | null } => ({
    home: '',
    shortReadPath: '',
    blockLstat: null
  })
)

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeOs>()
  return { ...actual, homedir: () => state.home || actual.homedir() }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const lstat = new Proxy(actual.lstat, {
    apply(target, thisArg, argArray) {
      return state.blockLstat
        ? state.blockLstat.then(() => Reflect.apply(target, thisArg, argArray))
        : Reflect.apply(target, thisArg, argArray)
    }
  })
  const open: typeof actual.open = async (path, ...rest) => {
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
  return { ...actual, lstat, open }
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
import { museHookService } from '../../muse/hook-service'
import { openClaudeHookService } from '../../openclaude/hook-service'
import { openCode2HookService, openCodeHookService } from '../../opencode/status-hooks/hook-service'
import { piTitlebarExtensionService } from '../../pi/managed-extensions/titlebar-extension-service'
import { qoderCnHookService, qoderHookService } from '../../qoder/hook-service'
import { qwenCodeHookService } from '../../qwen-code/hook-service'
import { zcodeHookService } from '../../zcode/hook-service'
import { readLocalAgentHookFootprint } from './local-agent-hook-footprint'

type PluginAgent = 'opencode' | 'opencode2' | 'pi' | 'omp' | 'prime-agent'
const PLUGIN_AGENTS: readonly PluginAgent[] = ['opencode', 'opencode2', 'pi', 'omp', 'prime-agent']

const CLEARED_ENV_KEYS: readonly string[] = [
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
  'ORCA_CODEX_HOME',
  'QWEN_HOME',
  'QWEN_CONFIG_DIR',
  'QWEN_CLI_HOME',
  'QODER_CONFIG_DIR',
  'QODER_CLI_HOME',
  'QODERCN_CONFIG_DIR',
  'QODERCN_CLI_HOME',
  'FACTORY_HOME_OVERRIDE',
  'GROK_HOME',
  'COPILOT_HOME',
  'HERMES_HOME',
  'KIRO_HOME',
  'KIMI_CODE_HOME',
  'JCODE_HOME',
  'DSH_HOME',
  'ZCODE_CLI_SETTINGS_FILE',
  'XDG_CONFIG_HOME',
  'PI_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PI_CONFIG_DIR'
]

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
  pi: (home) => {
    piTitlebarExtensionService.installManagedExtensions(join(home, '.pi', 'agent'), 'pi')
  },
  omp: (home) => {
    piTitlebarExtensionService.installManagedExtensions(join(home, '.omp', 'agent'), 'omp')
  },
  'prime-agent': (home) => {
    piTitlebarExtensionService.installManagedExtensions(
      join(home, '.prime', 'agent'),
      'prime-agent'
    )
  }
}

afterEach(() => {
  state.home = ''
  state.shortReadPath = ''
  state.blockLstat = null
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
        // Skip modern Codex's markerless [hooks.state] config.toml and the pre-seeded {} backup.
        ([rel]) =>
          !(target === 'codex' && rel === join('.codex', 'config.toml')) &&
          !(target === 'zcode' && rel === join('.zcode', 'cli', 'setting.json.bak'))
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

  it('returns absent for non-Orca scripts, generic agent-hooks paths, and shell startup files', async () => {
    const { home, env } = makeTempHome()
    const benignPs = Buffer.from('Write-Output "user-hook"', 'utf16le').toString('base64')
    writeFile(
      join(home, '.claude', 'settings.json'),
      JSON.stringify({
        statusLine: { type: 'command', command: 'bash ~/.local/bin/claude-statusline.sh' },
        hooks: {
          Stop: [
            { hooks: [{ type: 'command', command: 'python3 ~/bin/my-claude-hook.py' }] },
            { hooks: [{ type: 'command', command: '/bin/sh /custom/agent-hooks/run.sh' }] },
            { hooks: [{ type: 'command', command: '/bin/sh /home/u/not-orca/agent-hooks/x.sh' }] },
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
    writeFile(join(home, '.hermes', 'config.yaml'), 'plugins:\n  enabled:\n    - my-plugin\n')
    writeFile(join(home, '.config', 'opencode', 'tui.json'), '{"plugin":["my-tui-plugin"]}\n')
    // Shell startup files are never read; only env overrides passed in are probed.
    const relocated = join(home, 'shell-only-claude')
    writeFile(join(home, '.zshrc'), `export CLAUDE_CONFIG_DIR="${relocated}"\n`)
    writeFile(
      join(relocated, 'settings.json'),
      '{"hooks":{"Stop":[{"command":"/bin/sh ~/.orca/agent-hooks/claude-hook.sh"}]}}\n'
    )
    expect(await readLocalAgentHookFootprint({ homeDir: home, env })).toBe('absent')

    // Passing the same relocated directory through env finds it.
    expect(
      await readLocalAgentHookFootprint({
        homeDir: home,
        env: { ...env, CLAUDE_CONFIG_DIR: relocated }
      })
    ).toBe('present')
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

    const cases: [string, (home: string, env: NodeJS.ProcessEnv) => void][] = [
      ['zero-byte', (h) => writeFile(join(h, '.codex', 'config.toml'), '')],
      ['NUL-filled', (h) => writeFile(join(h, '.claude', 'settings.json'), Buffer.alloc(64))],
      [
        'short-read',
        (h) => {
          const p = join(h, '.claude', 'settings.json')
          writeFile(p, '{"theme":"dark"}\n')
          state.shortReadPath = p
        }
      ],
      [
        'invalid-utf8',
        (h) => writeFile(join(h, '.kimi-code', 'config.toml'), Buffer.from([0x7b, 0xff, 0xfe]))
      ],
      [
        'over-1MiB-cap',
        (h) => writeFile(join(h, '.cursor', 'hooks.json'), Buffer.alloc(1024 * 1024 + 1, 0x20))
      ],
      [
        'non-regular-dir',
        (h) => mkdirSync(join(h, '.gemini', 'settings.json'), { recursive: true })
      ],
      [
        'undecodable-encoded-command',
        (h) =>
          writeFile(
            join(h, '.claude', 'settings.json'),
            '{"hooks":{"Stop":[{"command":"powershell -EncodedCommand !!!bad!!!"}]}}'
          )
      ],
      [
        'over-16-encoded-commands',
        (h) =>
          writeFile(
            join(h, '.claude', 'settings.json'),
            JSON.stringify({
              hooks: {
                Stop: [
                  ...Array.from({ length: 16 }, () => ({
                    command: `powershell -EncodedCommand ${benignPs}`
                  })),
                  { command: `powershell -EncodedCommand ${orcaPs}` }
                ]
              }
            })
          )
      ],
      [
        'encoded-payload-over-64KiB',
        (h) =>
          writeFile(
            join(h, '.claude', 'settings.json'),
            JSON.stringify({
              hooks: { Stop: [{ command: `powershell -EncodedCommand ${oversizedOrcaPs}` }] }
            })
          )
      ],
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
      ['relative-PI_CODING_AGENT_DIR', (_h, e) => (e.PI_CODING_AGENT_DIR = 'local-pi')]
    ]

    if (process.platform !== 'win32') {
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

    // Deadline fires on stalled I/O even when an Orca marker exists.
    const { home, env } = makeTempHome()
    writeFile(
      join(home, '.claude', 'settings.json'),
      '{"hooks":{"Stop":[{"command":"/bin/sh ~/.orca/agent-hooks/claude-hook.sh"}]}}\n'
    )
    let release: (() => void) | undefined
    state.blockLstat = new Promise<void>((resolveBlock) => {
      release = resolveBlock
    })
    vi.useFakeTimers()
    const pending = readLocalAgentHookFootprint({ homeDir: home, env })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await pending, 'deadline').toBe('unknown')
    release?.()
  })

  it('returns present for backups, symlinks, legacy paths, and raw-text edge cases', async () => {
    const encodedPs = Buffer.from(
      "$scriptPath = Join-Path $env:USERPROFILE '.orca\\agent-hooks\\claude-hook.cmd'; & $scriptPath",
      'utf16le'
    ).toString('base64')

    const table: [string, (home: string) => void][] = [
      [
        'nested hook with wrong value types and duplicate keys',
        (h) =>
          writeFile(
            join(h, '.claude', 'settings.json'),
            '{"hooks":{"Stop":[{"hooks":[{"command":"echo user","timeout":{},"hooks":[{"command":"/bin/sh ~/.orca/agent-hooks/claude-hook.sh"}]}]}]},"hooks":{}}'
          )
      ],
      [
        'Windows wrapper script name',
        (h) =>
          writeFile(
            join(h, '.cursor', 'hooks.json'),
            '{"hooks":{"beforeSubmitPrompt":[{"command":"cursor-before-submit-prompt-hook.cmd"}]}}'
          )
      ],
      [
        'case variants and app-data agent-hooks path',
        (h) =>
          writeFile(
            join(h, '.codex', 'hooks.json'),
            '{"hooks":{"Stop":[{"Command":"/BIN/SH \\"/USERS/U/LIBRARY/APPLICATION SUPPORT/ORCA/AGENT-HOOKS/CODEX-HOOK.SH\\""}]}}'
          )
      ],
      [
        'Windows JSON-escaped orca-dev-wt agent-hooks path',
        (h) =>
          writeFile(
            join(h, '.codex', 'hooks.json'),
            '{"hooks":{"Stop":[{"command":"C:\\\\Users\\\\u\\\\AppData\\\\Roaming\\\\orca-dev-wt\\\\wt1\\\\agent-hooks\\\\codex-hook.cmd"}]}}'
          )
      ],
      [
        'Hermes profile config.yaml without plugin dir',
        (h) =>
          writeFile(
            join(h, '.hermes', 'profiles', 'work', 'config.yaml'),
            'plugins:\n  enabled:\n    - orca-status\n'
          )
      ],
      [
        'Kiro agent list hook with capitalized trigger',
        (h) =>
          writeFile(
            join(h, '.kiro', 'agents', 'custom.json'),
            '{"hooks":[{"trigger":"Stop","action":{"type":"command","command":"/home/u/.orca/agent-hooks/kiro-hook.sh"}}]}'
          )
      ],
      [
        'DSH patch truncated after opening marker',
        (h) =>
          writeFile(
            join(h, '.dsh', 'cordis.patch.yml'),
            '# >>> orca-managed-dsh-hooks (managed by Orca; do not edit) >>>\n'
          )
      ],
      [
        'Grok symlink-cleanup marker alone',
        (h) => writeFile(join(h, '.grok', 'hooks', 'orca-status.json.orca-cleaned-symlink'), '{}')
      ],
      [
        'NUL-filled Amp plugin file',
        (h) =>
          writeFile(join(h, '.config', 'amp', 'plugins', 'orca-agent-status.ts'), Buffer.alloc(32))
      ],
      [
        'encoded PowerShell command',
        (h) =>
          writeFile(
            join(h, '.claude', 'settings.json'),
            `{"hooks":{"Stop":[{"command":"powershell.exe -NoProfile -EncodedCommand ${encodedPs}"}]}}`
          )
      ],
      [
        'rolling .bak sibling of shared config alone',
        (h) =>
          writeFile(
            join(h, '.claude', 'settings.json.bak'),
            '{"hooks":{"Stop":[{"command":"/bin/sh ~/.orca/agent-hooks/claude-hook.sh"}]}}'
          )
      ],
      [
        'Orca-named .bak sibling alone',
        (h) =>
          writeFile(
            join(h, '.codex', 'orca-agent-status.config.toml.bak'),
            '# BEGIN ORCA AGENT STATUS HOOKS\n'
          )
      ]
    ]

    if (process.platform !== 'win32') {
      table.push([
        'symlinked shared config with marker only in resolved target .bak',
        (h) => {
          const target = join(h, 'dotfiles', 'actual.json')
          writeFile(target, '{"theme":"dark"}\n')
          writeFile(
            `${target}.bak`,
            '{"hooks":{"Stop":[{"command":"/bin/sh ~/.orca/agent-hooks/claude-hook.sh"}]}}\n'
          )
          mkdirSync(join(h, '.claude'), { recursive: true })
          symlinkSync(target, join(h, '.claude', 'settings.json'))
        }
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
