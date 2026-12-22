import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import type * as Os from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { toCodexAppServerResponseError } from '../../app-server/codex-app-server-request-error'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { openCodexThread } from '../threads/codex-structured-thread-open'
import { CODEX_STRUCTURED_AGENT } from './codex-structured-agent-definition'
import { codexStructuredLaunchPart } from './codex-structured-launch-resolution'

const state = vi.hoisted(() => {
  const reserved: readonly string[] = []
  return { homeDir: '', reserved }
})

vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof Os>()
  return { ...os, homedir: () => state.homeDir }
})

vi.mock('../../../mcp-servers/session-host-mcp-delivery', () => ({
  deliverHostMcpServers: async (
    _sessionId: string,
    _agent: string,
    tools: SessionMcpTools,
    ownNames: () => Promise<readonly string[]>
  ) => {
    state.reserved = await ownNames()
    return tools
  }
}))

const roots: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function writeServers(dir: string, ...names: string[]): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'config.toml'),
    names.map((name) => `[mcp_servers.${name}]\ncommand = "${name}"\n`).join('\n')
  )
}

describe('codexStructuredLaunchPart host-list name reservation', () => {
  it('reserves names from the launch account home, not a login-shell CODEX_HOME it overrides', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-own-mcp-'))
    roots.push(root)
    state.homeDir = join(root, 'home')
    const accountHome = join(root, 'account')
    const shellHome = join(root, 'third')
    const repo = join(root, 'repo')
    writeServers(join(state.homeDir, '.codex'), 'docs')
    // Launch preparation mirrors ~/.codex's servers into the managed account home.
    writeServers(accountHome, 'docs', 'account-srv')
    writeServers(shellHome, 'third-srv')
    writeServers(join(repo, '.codex'), 'project-srv')
    const environment = { CODEX_HOME: shellHome, ORCA_CODEX_HOME: accountHome }
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'codex',
      providerHandleChain: [],
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountHome)
    }
    const identity = {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: 'codex',
      providerHandle: null
    }

    await codexStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => ({ command: 'codex', prefixArgs: [] })
    })(
      {
        record,
        launchDirectory: async () => repo,
        baseEnvironment: async () => environment,
        launchEnv: () => ({}),
        environment: async () => environment,
        visuals: async () => null,
        instructions: async () => null,
        toolServers: async () => SessionMcpTools.none,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: () => {},
        commandSettings: () => ({}),
        readOnly: null,
        toolFree: false
      },
      identity
    )

    expect(state.reserved).toEqual(['docs', 'account-srv', 'project-srv'])
  })

  it('launches look-around runs ephemerally, supersedes unsaved retries, and still resumes legacy saved runs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-look-around-'))
    roots.push(root)
    state.homeDir = join(root, 'home')
    const accountHome = join(root, 'account')
    const repo = join(root, 'repo')
    const resolve = async (
      readOnly: 'look-around' | null,
      existingThreadId: string | null = null
    ) => {
      const handle = existingThreadId ? codexProviderHandle(existingThreadId) : null
      const record = {
        ...agentSessionRecordFixture(),
        provider: 'codex',
        providerHandleChain: handle
          ? [
              {
                linkId: 'link-1',
                handle,
                origin: 'created' as const,
                mintedAtFence: 1,
                observedAt: 1
              }
            ]
          : [],
        accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountHome)
      }
      return codexStructuredLaunchPart({
        resolveLaunchArgs: () => [],
        savedSession: { hasProviderTurn: async () => true },
        resolveCommand: () => ({ command: 'codex', prefixArgs: [] })
      })(
        {
          record,
          launchDirectory: async () => repo,
          baseEnvironment: async () => ({}),
          launchEnv: () => ({}),
          environment: async () => ({}),
          visuals: async () => null,
          instructions: async () => null,
          toolServers: async () => SessionMcpTools.none,
          linkedSkills: async () => NO_LINKED_SKILLS,
          ownSkills: async () => [],
          linkedSkillsRefused: () => {},
          commandSettings: () => ({}),
          readOnly,
          toolFree: false
        },
        {
          sessionId: record.sessionId,
          workspaceId: record.location.workspaceId,
          hostId: record.location.executionHostId,
          agent: 'codex',
          providerHandle: handle
        }
      )
    }

    const freshLook = await resolve('look-around')
    expect(freshLook.launch.ephemeral).toBe(true)
    expect(freshLook.launch.readOnly).toBe('look-around')

    const retryLook = await resolve('look-around', 'thr-ephemeral-1')
    expect(retryLook.launch.ephemeral).toBe(true)
    expect(retryLook.launch.supersedeIfUnsaved).toBe(true)

    const normal = await resolve(null, 'thr-normal-1')
    expect(normal.launch.ephemeral).toBeUndefined()
    expect(normal.launch.supersedeIfUnsaved).toBeUndefined()

    const starts: Record<string, unknown>[] = []
    const stubConnection = (savedThreads: ReadonlySet<string>) => ({
      request: async (method: string, params?: Record<string, unknown>) => {
        if (method === 'thread/start') {
          starts.push(params ?? {})
          return {
            thread: { id: 'thr-new', ...(params?.ephemeral === true ? { ephemeral: true } : {}) }
          }
        }
        if (method === 'thread/resume') {
          const id = String(params?.threadId ?? '')
          if (!savedThreads.has(id)) {
            throw toCodexAppServerResponseError('thread/resume', {
              code: -32600,
              message: `no rollout found for thread id ${id}`
            })
          }
          return { thread: { id } }
        }
        return {}
      }
    })

    const openedFresh = await openCodexThread(
      stubConnection(new Set()),
      { ...freshLook.launch, cwd: repo },
      null
    )
    expect(openedFresh.ephemeral).toBe(true)
    expect(starts[0]?.ephemeral).toBe(true)

    const openedRetry = await openCodexThread(
      stubConnection(new Set()),
      { ...retryLook.launch, cwd: repo },
      null
    )
    expect(openedRetry.supersededThreadId).toBe('thr-ephemeral-1')
    expect(openedRetry.ephemeral).toBe(true)

    const openedLegacy = await openCodexThread(
      stubConnection(new Set(['thr-ephemeral-1'])),
      { ...retryLook.launch, cwd: repo },
      null
    )
    expect(openedLegacy.threadId).toBe('thr-ephemeral-1')
    expect(openedLegacy.supersededThreadId).toBeUndefined()
    expect(openedLegacy.ephemeral).toBeUndefined()
  })
})

describe('Codex history across account switches', () => {
  const canDeny = process.platform !== 'win32' && process.getuid?.() !== 0
  it.each([
    'third',
    'rewound',
    'old copy',
    'matching copy',
    '10/20/30',
    'missing first',
    'stale rewind',
    'behind last account',
    ...(canDeny ? ['unreadable'] : [])
  ])('resumes a moved chat with separate history (%s)', async (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'codex-account-switch-'))
    roots.push(root)
    state.homeDir = join(root, 'home')
    vi.stubEnv('HOME', state.homeDir)
    vi.stubEnv('USERPROFILE', state.homeDir)
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const [homeA, homeB, homeC] = ['a', 'b', 'c'].map((d) => join(root, d))
    const thread = '01a1873b-dd61-7641-926c-60dddd810887'
    const baseName = `rollout-2026-10-29T16-06-51-${thread}.jsonl`
    const at = (home: string) => join(home, 'sessions', '2026', '10', '29', baseName)
    const write = (home: string, text: string) => {
      mkdirSync(dirname(at(home)), { recursive: true })
      writeFileSync(at(home), text)
    }
    const home = (path: string) => agentSessionAccountHome(CODEX_STRUCTURED_AGENT, path)
    const h = codexProviderHandle(thread)
    const base = agentSessionRecordFixture()
    const run = (launchedPath: string | undefined, targetPath: string) => {
      const record = {
        ...base,
        provider: 'codex',
        providerHandleChain: [{ ...base.providerHandleChain[0], handle: h }],
        accountHome: home(homeA),
        ...(launchedPath ? { launchedAccount: { fence: 2, accountHome: home(launchedPath) } } : {})
      }
      return codexStructuredLaunchPart({
        resolveLaunchArgs: () => [],
        savedSession: { hasProviderTurn: async () => true },
        resolveCommand: () => ({ command: 'codex', prefixArgs: [] }),
        prepareLaunchAccountHome: async () => home(targetPath)
      })(
        {
          record,
          launchDirectory: async () => root,
          baseEnvironment: async () => ({}),
          launchEnv: () => ({}),
          environment: async () => ({}),
          visuals: async () => null,
          instructions: async () => null,
          toolServers: async () => SessionMcpTools.none,
          linkedSkills: async () => NO_LINKED_SKILLS,
          ownSkills: async () => [],
          linkedSkillsRefused: () => {},
          commandSettings: () => ({}),
          readOnly: null,
          toolFree: false
        },
        {
          sessionId: record.sessionId,
          workspaceId: record.location.workspaceId,
          hostId: record.location.executionHostId,
          agent: 'codex',
          providerHandle: h
        }
      )
    }

    write(homeA, 'one\n')
    await run(homeA, homeB)
    expect(readFileSync(at(homeB), 'utf8')).toBe('one\n')
    // Separate disks make independent copies instead of hard links.
    unlinkSync(at(homeB))
    write(homeB, 'one\ntwo\n')
    const branch = (home: string) =>
      at(home).replace('.jsonl', '_01a1873b-dd61-7641-926c-60dddd810888.jsonl')
    if (mode === '10/20/30') {
      const ten = 'message\n'.repeat(10)
      write(homeC, ten)
      write(homeA, ten)
      writeFileSync(branch(homeA), ten)
      write(homeB, ten.repeat(3))
      await run(homeB, homeC)
      expect(readFileSync(at(homeC), 'utf8')).toBe(ten)
      expect(readFileSync(branch(homeC), 'utf8')).toBe(ten)
      return
    }
    if (mode === 'missing first') {
      mkdirSync(dirname(at(homeC)), { recursive: true })
      writeFileSync(branch(homeC), 'existing branch\n')
      await run(homeB, homeC)
      expect(readFileSync(at(homeC), 'utf8')).toBe('one\n')
      expect(readFileSync(branch(homeC), 'utf8')).toBe('existing branch\n')
      return
    }
    if (mode === 'stale rewind') {
      const branch2 = (home: string) =>
        at(home).replace('.jsonl', '_01a1873b-dd61-7641-926c-60dddd810889.jsonl')
      write(homeB, 'one\n')
      write(homeC, 'one\n')
      writeFileSync(branch(homeA), 'rewind-1\n')
      writeFileSync(branch(homeC), 'rewind-1\n')
      writeFileSync(branch(homeB), 'rewind-1\nturn-on-b\n')
      writeFileSync(branch2(homeB), 'rewind-2\n')
      for (const file of [at(homeA), branch(homeA), at(homeC), branch(homeC)]) {
        utimesSync(file, 1_700_000_000, 1_700_000_000)
      }
      for (const file of [at(homeB), branch(homeB), branch2(homeB)]) {
        utimesSync(file, 1_700_000_010, 1_700_000_010)
      }
      await run(homeB, homeC)
      expect(readFileSync(at(homeC), 'utf8')).toBe('one\n')
      expect(readFileSync(branch(homeC), 'utf8')).toBe('rewind-1\n')
      expect(existsSync(branch2(homeC))).toBe(false)
      return
    }
    if (mode === 'behind last account') {
      write(homeB, 'one\n')
      utimesSync(at(homeB), 1_700_000_000, 1_700_000_000)
      write(homeA, 'one\ntwo\nthree\n')
      utimesSync(at(homeA), 1_700_000_010, 1_700_000_010)
      await run(homeB, homeC)
      expect(readFileSync(at(homeC), 'utf8')).toBe('one\ntwo\nthree\n')
      return
    }
    if (mode === 'unreadable') {
      const day = join(dirname(at(homeB)), '..', '30')
      mkdirSync(day, { mode: 0 })
      try {
        await run(homeB, homeC)
        expect(readFileSync(at(homeC), 'utf8')).toBe('one\n')
      } finally {
        chmodSync(day, 0o700)
      }
      return
    }
    if (mode !== 'third') {
      writeFileSync(branch(homeB), 'rewound\n')
    }
    if (mode === 'old copy') {
      write(homeC, 'one\n')
    } else if (mode === 'matching copy') {
      write(homeC, 'one\ntwo\n')
    }
    await run(homeB, homeC)
    if (mode === 'old copy') {
      expect(readFileSync(at(homeC), 'utf8')).toBe('one\n')
      expect(existsSync(branch(homeC))).toBe(false)
    } else if (mode === 'third') {
      expect(readFileSync(at(homeC), 'utf8')).toBe('one\ntwo\n')
    } else {
      expect(readFileSync(branch(homeC), 'utf8')).toBe('rewound\n')
    }
  })
})
