import { createHash } from 'node:crypto'
import type { SFTPWrapper } from 'ssh2'
import { ANTIGRAVITY_EVENTS } from '../../../antigravity/hook-events'
import { getAntigravityManagedCommand } from '../../../antigravity/hook-command'
import {
  applyManagedAntigravityTuiState,
  getAntigravityTuiStatePosixCommand,
  installRemoteAntigravityTuiStateSettings
} from '../../../antigravity/tui-state-settings'
import { getManagedEventHook } from '../../../claude/hooks/claude-managed-event-hook'
import {
  CLAUDE_HOOK_SETTINGS,
  OPENCLAUDE_HOOK_SETTINGS,
  type ClaudeCompatibleHookSettings
} from '../../../claude/hooks/hook-settings'
import { getManagedStatusLineCommand } from '../../../claude/hooks/statusline-script'
import { buildCodexHookCommand } from '../../../codex/hooks/definitions/codex-hook-command-form'
import {
  COPILOT_EVENTS,
  getManagedCommand as getCopilotManagedCommand
} from '../../../copilot/copilot-managed-hook-definitions'
import { getManagedCommand as getCursorManagedCommand } from '../../../cursor/hook-script'
import { getDevinManagedCommand } from '../../../devin/hook-settings'
import { getDshManagedCommand } from '../../../dsh/hook-settings'
import { getGrokManagedCommand } from '../../../grok/grok-hook-script'
import { getJcodeManagedCommand } from '../../../jcode/hook-settings'
import { getManagedCommand as getKimiManagedCommand } from '../../../kimi/hook-service'
import { getKiroManagedCommand, getKiroStandaloneManagedCommand } from '../../../kiro/hook-settings'
import { getMuseManagedCommand } from '../../../muse/hook-settings'
import { QWEN_CODE_HOOK_SETTINGS } from '../../../qwen-code/hook-service'
import { getZCodeManagedCommand } from '../../../zcode/hook-settings'
import { wrapPosixHookCommand } from '../commands/posix-hook-command'
import { wrapWindowsBatchHookCommand } from '../commands/windows-direct-cmd-hook-command'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../commands/windows-native-hook-executable'
import {
  installRemoteManagedAgentHooks,
  REMOTE_MANAGED_HOOK_INSTALLER_AGENTS
} from '../remote-managed-hook-installers'

const compat = (
  configDirName: ClaudeCompatibleHookSettings['configDirName'],
  scriptBaseName: ClaudeCompatibleHookSettings['scriptBaseName'],
  ps = false
): ClaudeCompatibleHookSettings => ({
  configDirName,
  scriptBaseName,
  usesWindowsCompatLauncher: true,
  ...(ps ? { windowsHookShell: 'powershell' as const } : {})
})

const COMPAT_SETTINGS: readonly (readonly [string, ClaudeCompatibleHookSettings])[] = [
  ['qoder', compat('.qoder', 'qoder-hook', true)],
  ['qoder-cn', compat('.qoder-cn', 'qoder-cn-hook', true)],
  ['qwen-code', QWEN_CODE_HOOK_SETTINGS],
  ['codebuddy', compat('.codebuddy', 'codebuddy-hook')]
]

const WIN_ENV = { SystemRoot: 'C:\\Windows' } as const
const ROOTS = {
  win32: [
    ['plain', 'C:\\Users\\Alice'],
    ['unicode', 'C:\\Users\\Jane Zoë']
  ],
  posix: [
    ['plain', '/home/alice'],
    ['unicode', '/home/Jane Zoë']
  ]
} as const

const sha256 = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

type Callback = (err: (Error & { code?: number }) | null, value?: unknown) => void

function createMemorySftp(initial: Record<string, string> = {}) {
  const files = new Map<string, string>(Object.entries(initial))
  const err = (msg: string, code: number) => Object.assign(new Error(msg), { code })
  const norm = (p: string) => p.replace(/\/+/g, '/')
  const sftp = {
    readFile(p: string, enc: unknown, cb?: Callback) {
      const val = files.get(norm(p))
      ;(typeof enc === 'function' ? (enc as Callback) : cb!)(
        val === undefined ? err(`ENOENT: ${p}`, 2) : null,
        val
      )
    },
    writeFile(p: string, data: string | Buffer, opts: unknown, cb?: Callback) {
      files.set(norm(p), typeof data === 'string' ? data : data.toString('utf8'))
      ;(typeof opts === 'function' ? (opts as Callback) : cb!)(null)
    },
    stat(p: string, cb: Callback) {
      const key = norm(p)
      if (files.has(key)) {
        return cb(null, { mode: 0o100600 })
      }
      const prefix = key.endsWith('/') ? key : `${key}/`
      const isDir = [...files.keys()].some((k) => k.startsWith(prefix))
      cb(isDir ? null : err(`ENOENT: ${p}`, 2), isDir ? { mode: 0o040755 } : undefined)
    },
    readdir(p: string, cb: Callback) {
      const prefix = `${norm(p).replace(/\/$/, '')}/`
      const names = new Set(
        [...files.keys()]
          .filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
          .map((k) => k.slice(prefix.length))
      )
      cb(
        null,
        [...names].sort().map((filename) => ({ filename }))
      )
    },
    mkdir(_p: string, opts: unknown, cb?: Callback) {
      ;(typeof opts === 'function' ? (opts as Callback) : cb!)(null)
    },
    chmod: (_p: string, _mode: number, cb: Callback) => cb(null),
    unlink: (p: string, cb: Callback) => cb(files.delete(norm(p)) ? null : err(`ENOENT: ${p}`, 2)),
    rename(src: string, dst: string, cb: Callback) {
      const val = files.get(norm(src))
      if (val === undefined) {
        cb(err(`ENOENT: ${src}`, 2))
      } else {
        files.set(norm(dst), val)
        files.delete(norm(src))
        cb(null)
      }
    },
    ext_openssh_hardlink(src: string, dst: string, cb: Callback) {
      const val = files.get(norm(src))
      if (val === undefined) {
        cb(err(`ENOENT: ${src}`, 2))
      } else if (files.has(norm(dst))) {
        cb(err(`EEXIST: ${dst}`, 4))
      } else {
        files.set(norm(dst), val)
        cb(null)
      }
    }
  } as unknown as SFTPWrapper
  return { sftp, files }
}

function withPlatformAndEnv<T>(platform: NodeJS.Platform, run: () => T): T {
  const prevPlatform = process.platform
  const prevRoot = process.env.SystemRoot
  const prevComSpec = process.env.ComSpec
  Object.defineProperty(process, 'platform', { configurable: true, value: platform })
  process.env.SystemRoot = WIN_ENV.SystemRoot
  delete process.env.ComSpec
  try {
    return run()
  } finally {
    Object.defineProperty(process, 'platform', { configurable: true, value: prevPlatform })
    if (prevRoot === undefined) {
      delete process.env.SystemRoot
    } else {
      process.env.SystemRoot = prevRoot
    }
    if (prevComSpec !== undefined) {
      process.env.ComSpec = prevComSpec
    }
  }
}

function recordCommonAgents(
  record: (agent: string, payload: unknown) => void,
  p: (name: string) => string,
  ext: 'cmd' | 'sh',
  platform: NodeJS.Platform
): void {
  for (const [agent, settings] of COMPAT_SETTINGS) {
    record(agent, getManagedEventHook('Stop', p(`${settings.scriptBaseName}.${ext}`), settings))
  }
  record('codex', buildCodexHookCommand(p(`codex-hook.${ext}`), platform, WIN_ENV))
  record(
    'gemini',
    platform === 'win32'
      ? wrapWindowsBatchHookCommand(p('gemini-hook.cmd'))
      : wrapPosixHookCommand(p('gemini-hook.sh'), {}, { fallbackStdout: '{}' })
  )
  record('cursor', [
    getCursorManagedCommand(p(`cursor-hook.${ext}`), 'stop'),
    getCursorManagedCommand(p(`cursor-hook.${ext}`), 'beforeSubmitPrompt')
  ])
  for (const agent of ['droid', 'command-code'] as const) {
    record(
      agent,
      platform === 'win32'
        ? wrapWindowsBatchHookCommand(p(`${agent}-hook.cmd`))
        : wrapPosixHookCommand(p(`${agent}-hook.sh`))
    )
  }
  record('grok', getGrokManagedCommand(p(`grok-hook.${ext}`)))
  record(
    'copilot',
    COPILOT_EVENTS.map((ev) => getCopilotManagedCommand(p(`copilot-hook.${ext}`), ev))
  )
  record('devin', getDevinManagedCommand(p(`devin-hook.${ext}`)))
  record('kimi', getKimiManagedCommand(p(`kimi-hook.${ext}`)))
  record('muse', getMuseManagedCommand(p(`muse-hook.${ext}`)))
  record('zcode', getZCodeManagedCommand(p(`zcode-hook.${ext}`)))
  record('dsh', getDshManagedCommand(p(`dsh-hook.${ext}`)))
  record('jcode', getJcodeManagedCommand(p(`jcode-hook.${ext}`)))
  record('kiro', [
    getKiroManagedCommand(p(`kiro-hook.${ext}`)),
    getKiroStandaloneManagedCommand(p(`kiro-hook.${ext}`))
  ])
}

export async function collectContractDigests(): Promise<Record<string, string>> {
  const out: Record<string, string> = {}

  withPlatformAndEnv('win32', () => {
    for (const [kind, root] of ROOTS.win32) {
      const p = (name: string) => `${root}\\.orca\\agent-hooks\\${name}`
      const native = p(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME)
      const record = (agent: string, payload: unknown) => {
        out[`win32:${kind}:${agent}`] = sha256(payload)
      }
      const statusPath =
        kind === 'plain'
          ? p('claude-statusline.cmd')
          : p('claude-statusline.cmd').replaceAll('\\', '/')
      record('claude', [
        getManagedEventHook('Stop', p('claude-hook.cmd'), CLAUDE_HOOK_SETTINGS, native, {
          execForm: true
        }),
        getManagedEventHook('Stop', p('claude-hook.cmd'), CLAUDE_HOOK_SETTINGS, native),
        getManagedEventHook('Stop', p('claude-hook.cmd'), CLAUDE_HOOK_SETTINGS),
        getManagedStatusLineCommand(statusPath)
      ])
      record(
        'openclaude',
        getManagedEventHook(
          'Stop',
          p('openclaude-hook.cmd').replaceAll('\\', '/'),
          OPENCLAUDE_HOOK_SETTINGS
        )
      )
      recordCommonAgents(record, p, 'cmd', 'win32')
    }
  })

  for (const platform of ['darwin', 'linux'] as const) {
    withPlatformAndEnv(platform, () => {
      for (const [kind, root] of ROOTS.posix) {
        const p = (name: string) => `${root}/.orca/agent-hooks/${name}`
        const record = (agent: string, payload: unknown) => {
          out[`${platform}:${kind}:${agent}`] = sha256(payload)
        }
        const tuiCmd = getAntigravityTuiStatePosixCommand(p('antigravity-tui-state.sh'))
        record('antigravity', {
          events: ANTIGRAVITY_EVENTS.map((ev) =>
            getAntigravityManagedCommand(p('antigravity-hook.sh'), ev)
          ),
          tuiTitle: applyManagedAntigravityTuiState({}, tuiCmd).config,
          tuiStatusLine: applyManagedAntigravityTuiState(
            { title: { type: 'command', command: '~/user.sh' } },
            tuiCmd
          ).config
        })
        record('claude', [
          ...(['Stop', 'PermissionRequest', 'PreToolUse', 'PostCompact'] as const).map((ev) =>
            getManagedEventHook(ev, p('claude-hook.sh'), CLAUDE_HOOK_SETTINGS)
          ),
          getManagedStatusLineCommand(p('claude-statusline.sh'))
        ])
        record(
          'openclaude',
          getManagedEventHook('Stop', p('openclaude-hook.sh'), OPENCLAUDE_HOOK_SETTINGS)
        )
        recordCommonAgents(record, p, 'sh', platform)
      }
    })
  }

  for (const mode of ['ssh', 'wsl'] as const) {
    for (const [kind, remoteHome] of ROOTS.posix) {
      const { sftp, files } = createMemorySftp({
        [`${remoteHome}/.kiro/agents/default.json`]: '{}\n'
      })
      await installRemoteManagedAgentHooks(sftp, remoteHome, {
        agents: REMOTE_MANAGED_HOOK_INSTALLER_AGENTS,
        ...(mode === 'wsl'
          ? {
              spoolClaudeToolEvents: true,
              codexHomeDir: `${remoteHome}/.codex-wsl`,
              deferTrustUntilConfigToml: true
            }
          : {})
      })
      for (const [filePath, content] of [...files.entries()]
        .filter(([k]) => !k.startsWith(`${remoteHome}/.orca/agent-hooks/`))
        .sort(([a], [b]) => a.localeCompare(b))) {
        out[`${mode}:${kind}:${filePath.slice(remoteHome.length + 1)}`] = sha256(content)
      }
      const fallback = createMemorySftp({
        [`${remoteHome}/.gemini/antigravity-cli/settings.json`]:
          '{"title":{"type":"command","command":"~/user.sh"}}\n'
      })
      await installRemoteAntigravityTuiStateSettings(fallback.sftp, remoteHome)
      out[`${mode}:${kind}:antigravity-tui-statusLine`] = sha256(
        fallback.files.get(`${remoteHome}/.gemini/antigravity-cli/settings.json`)
      )
    }
  }

  return out
}
