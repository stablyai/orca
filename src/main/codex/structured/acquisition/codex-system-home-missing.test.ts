import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as codexHomePaths from '../../configuration/homes/codex-home-paths'
import { codexSystemHomeMissingCheck } from './codex-system-home-missing'
import { codexConnectionOpener } from './codex-structured-connection-opener'
import { chat, fakeCodex } from '../../app-server/shared-servers/codex-shared-server-pool-fixture'
import {
  providerStartupFailureFact,
  structuredAgentSessionStartFailureFact
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { failedAcquisitionSettlement } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-failed-create-refusal'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

// Folder checks can be held, to land a change between the check's own observations.
type FsOverride = {
  lstat?: (path: string) => Promise<{ isDirectory: () => boolean }>
  realpath?: (path: string) => Promise<string>
  stat?: (path: string) => Promise<{ isDirectory: () => boolean; dev: number; ino: number }>
  access?: (path: string) => Promise<void>
}
const fsHooks: {
  statHook: ((path: string) => unknown) | null
  override: FsOverride | null
} = vi.hoisted(() => ({ statHook: null, override: null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  async function stat(...args: Parameters<typeof actual.stat>) {
    await fsHooks.statHook?.(String(args[0]))
    return fsHooks.override?.stat ? fsHooks.override.stat(String(args[0])) : actual.stat(...args)
  }
  async function lstat(...args: Parameters<typeof actual.lstat>) {
    return fsHooks.override?.lstat ? fsHooks.override.lstat(String(args[0])) : actual.lstat(...args)
  }
  async function realpath(...args: Parameters<typeof actual.realpath>) {
    return fsHooks.override?.realpath
      ? fsHooks.override.realpath(String(args[0]))
      : actual.realpath(...args)
  }
  async function access(...args: Parameters<typeof actual.access>) {
    return fsHooks.override?.access
      ? fsHooks.override.access(String(args[0]))
      : actual.access(...args)
  }
  return {
    ...actual,
    stat,
    lstat,
    realpath,
    access,
    default: { ...actual, stat, lstat, realpath, access }
  }
})

let root: string
let home: string
let systemHome: string
let workspace: string
let codex: ReturnType<typeof fakeCodex>
let chats = 0

type Open = {
  workspace?: string
  selected?: () => boolean
  attempt?: { cancelled: boolean }
  signal?: AbortSignal
  codexVersion?: string | null
  args?: string[]
  env?: Record<string, string>
}

function open(options: Open = {}) {
  const opener = codexConnectionOpener(
    { sharedServers: () => true, systemDefaultHomeSelected: options.selected ?? (() => true) },
    `chat-${chats++}`,
    options.codexVersion === undefined
      ? { codexVersion: '0.167.0' }
      : options.codexVersion
        ? { codexVersion: options.codexVersion }
        : {},
    {
      attempt: options.attempt ?? { cancelled: false },
      ...(options.signal ? { signal: options.signal } : {})
    },
    'linux',
    () => codex.pool
  )
  return opener(
    {
      command: '/usr/local/bin/codex',
      args: options.args ?? ['app-server'],
      cwd: options.workspace ?? workspace,
      env: { CODEX_HOME: systemHome, ...options.env }
    },
    chat().handlers
  )
}

describe.skipIf(process.platform === 'win32')('a missing System Default ~/.codex', () => {
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-system-home-')))
    home = join(root, 'home')
    systemHome = join(home, '.codex')
    workspace = join(root, 'work')
    mkdirSync(home)
    mkdirSync(workspace)
    vi.stubEnv('HOME', home)
    codex = fakeCodex()
  })

  afterEach(() => {
    fsHooks.statHook = null
    fsHooks.override = null
    vi.unstubAllEnvs()
    chmodSync(home, 0o755)
    rmSync(root, { recursive: true, force: true })
  })

  it('refuses a fresh server, spawning and creating nothing, with one typed meaning', async () => {
    const error = await open().catch((caught: unknown) => caught)
    expect(codex.servers).toHaveLength(0)
    expect(existsSync(systemHome)).toBe(false)
    expect(error).toMatchObject({
      name: 'AgentSessionPreSpawnError',
      reason: 'codexSystemHomeMissing'
    })
    expect(providerStartupFailureFact(error).kind).toBe('codexSystemHomeMissing')
    const settled = failedAcquisitionSettlement(error, { record: null, newSession: true })
    expect(settled.exitProof).toBe('processless')
    expect(settled.outcome.details).toEqual({ reason: 'codexSystemHomeMissing' })
    const replayed = structuredAgentSessionStartFailureFact({
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'codexSystemHomeMissing' },
        settled.outcome.message ?? ''
      ),
      newSession: true
    })
    expect(replayed.kind).toBe('codexSystemHomeMissing')
    expect(settled.outcome.message).not.toContain(root)
  })

  it.each<[string, () => Open]>([
    [
      '~/.codex is a folder',
      () => {
        mkdirSync(systemHome)
        return {}
      }
    ],
    [
      '~/.codex is a file',
      () => {
        writeFileSync(systemHome, '')
        return {}
      }
    ],
    [
      '~/.codex is a dangling link',
      () => {
        symlinkSync(join(root, 'gone'), systemHome)
        return {}
      }
    ],
    [
      'the chat folder is gone',
      () => {
        rmSync(workspace, { recursive: true })
        return {}
      }
    ],
    [
      'the home folder is read-only',
      () => {
        chmodSync(home, 0o500)
        return {}
      }
    ],
    ['the start was cancelled', () => ({ attempt: { cancelled: true } })],
    ['the start was stopped', () => ({ signal: AbortSignal.abort() })],
    ['System Default is no longer selected', () => ({ selected: () => false })],
    ['the Codex version is unknown', () => ({ codexVersion: null })],
    ['an argument depends on the folder', () => ({ args: ['-c', 'a="b"', 'app-server'] })],
    ['another home is selected', () => ({ env: { CODEX_HOME: join(root, 'managed', '.codex') } })],
    [
      'the child runs under another HOME',
      () => {
        mkdirSync(join(root, 'other'))
        return { env: { HOME: join(root, 'other') } }
      }
    ]
  ])('starts as before when %s', async (situation, arrange) => {
    // Root can write a read-only folder, so that control proves nothing there.
    if (situation === 'the home folder is read-only' && process.getuid?.() === 0) {
      return
    }
    await expect(open(arrange())).resolves.toBeDefined()
    expect(codex.servers).toHaveLength(1)
  })

  it('joins a live server unchecked, and one that starts during the check wins', async () => {
    mkdirSync(systemHome)
    await open()
    rmSync(systemHome, { recursive: true })
    const inspected: string[] = []
    fsHooks.statHook = (path) => {
      if (path === workspace) {
        inspected.push(path)
      }
    }
    await expect(open()).resolves.toBeDefined()
    expect(inspected).toEqual([])
    expect(codex.servers).toHaveLength(1)

    codex = fakeCodex()
    let started = false
    fsHooks.statHook = async (path) => {
      if (path === workspace && !started) {
        started = true
        const arrived = {
          command: '/usr/local/bin/codex',
          args: ['app-server'],
          cwd: workspace,
          env: { CODEX_HOME: systemHome }
        }
        await codex.pool.open(arrived, chat().handlers, {
          sessionId: 'arrived',
          skillRoots: [],
          codexVersion: '0.167.0'
        })
      }
    }
    await expect(open()).resolves.toBeDefined()
    expect(codex.servers).toHaveLength(1)
  })

  it('sees ~/.codex again after the folder check: one made meanwhile starts', async () => {
    fsHooks.statHook = (path) => {
      if (path === workspace && !existsSync(systemHome)) {
        mkdirSync(systemHome)
      }
    }
    await expect(open()).resolves.toBeDefined()
    expect(codex.servers).toHaveLength(1)
  })

  it("decides each open for its own folder: one chat's refusal is never another's", async () => {
    const gone = join(root, 'gone-work')
    let refused!: Promise<unknown>
    fsHooks.statHook = async (path) => {
      if (path === gone) {
        await refused.catch(() => {})
      }
    }
    refused = open()
    const other = open({ workspace: gone })
    await expect(refused).rejects.toMatchObject({ reason: 'codexSystemHomeMissing' })
    await expect(other).resolves.toBeDefined()
    expect(codex.servers).toHaveLength(1)
  })
})

describe('a missing System Default %USERPROFILE%\\.codex on Windows', () => {
  afterEach(() => {
    fsHooks.statHook = null
    fsHooks.override = null
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('refuses a fresh shared server when %USERPROFILE%\\.codex is absent, and allows overrides or non-absolute paths', async () => {
    const userHome = 'C:\\Users\\Alice'
    const winSystemHome = `${userHome}\\.codex`
    const winWorkspace = 'C:\\work\\repo'
    const winCommand = 'C:\\Program Files\\Codex\\codex.exe'
    vi.stubEnv('USERPROFILE', userHome)
    vi.spyOn(codexHomePaths, 'getSystemCodexHomePath').mockReturnValue(winSystemHome)
    const dirs = new Set([userHome.toLowerCase(), winWorkspace.toLowerCase()])
    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    fsHooks.override = {
      lstat: async (target) => {
        if (!dirs.has(target.toLowerCase())) {
          throw enoent()
        }
        return { isDirectory: () => true }
      },
      realpath: async (target) => {
        if (!dirs.has(target.toLowerCase())) {
          throw enoent()
        }
        return target
      },
      stat: async (target) => {
        const key = target.toLowerCase()
        if (!dirs.has(key)) {
          throw enoent()
        }
        return { isDirectory: () => true, dev: 1, ino: key === userHome.toLowerCase() ? 10 : 20 }
      },
      access: async () => undefined
    }

    const check = codexSystemHomeMissingCheck({
      platform: 'win32',
      codexVersion: '0.167.0',
      current: () => true
    })
    const chatLaunch = {
      command: winCommand,
      args: ['app-server'],
      cwd: winWorkspace,
      env: { CODEX_HOME: winSystemHome }
    }
    const serverLaunch = { ...chatLaunch, cwd: winSystemHome }
    const refusal = await check(chatLaunch, serverLaunch)
    expect(refusal?.()).toMatchObject({
      name: 'AgentSessionPreSpawnError',
      reason: 'codexSystemHomeMissing'
    })

    // Another USERPROFILE or a drive-relative path declines refusal.
    const otherProfile = await check(
      { ...chatLaunch, env: { CODEX_HOME: winSystemHome, USERPROFILE: 'C:\\Users\\Other' } },
      { ...serverLaunch, env: { CODEX_HOME: winSystemHome, USERPROFILE: 'C:\\Users\\Other' } }
    )
    expect(otherProfile).toBeNull()
    const driveRelative = await check({ ...chatLaunch, cwd: '\\work\\repo' }, serverLaunch)
    expect(driveRelative).toBeNull()
  })
})
