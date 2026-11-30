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
import { codexConnectionOpener } from './codex-structured-connection-opener'
import { chat, fakeCodex } from '../../app-server/shared-servers/codex-shared-server-pool-fixture'
import {
  providerStartupFailureFact,
  structuredAgentSessionStartFailureFact
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { failedAcquisitionSettlement } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-failed-create-refusal'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

// Folder checks can be held, to land a change between the check's own observations.
const statHook: { run: ((path: string) => unknown) | null } = vi.hoisted(() => ({ run: null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  async function stat(...args: Parameters<typeof actual.stat>) {
    await statHook.run?.(String(args[0]))
    return actual.stat(...args)
  }
  return { ...actual, stat, default: { ...actual, stat } }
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
    statHook.run = null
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
    statHook.run = (path) => {
      if (path === workspace) {
        inspected.push(path)
      }
    }
    await expect(open()).resolves.toBeDefined()
    expect(inspected).toEqual([])
    expect(codex.servers).toHaveLength(1)

    codex = fakeCodex()
    let started = false
    statHook.run = async (path) => {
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
    statHook.run = (path) => {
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
    statHook.run = async (path) => {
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
