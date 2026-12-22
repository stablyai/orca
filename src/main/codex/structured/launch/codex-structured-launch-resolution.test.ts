import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

  it('transfers latest history from launchedAccount on A -> C -> A and A -> B -> C', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-account-return-'))
    roots.push(root)
    state.homeDir = join(root, 'home')
    vi.stubEnv('HOME', state.homeDir)
    vi.stubEnv('USERPROFILE', state.homeDir)
    vi.stubEnv('CODEX_HOME', '')
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'user-data'))
    const [homeA, homeB, homeC, repo] = ['a', 'b', 'c', 'repo'].map((d) => join(root, d))
    const thread = '01a1873b-dd61-7641-926c-60dddd810887'
    const baseName = `rollout-2026-10-29T16-06-51-${thread}.jsonl`
    const segName = `rollout-2026-12-17T09-00-00-${thread}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fb.jsonl`
    const at = (home: string, name = baseName) => join(home, 'sessions', '2026', '10', '29', name)
    const write = (home: string, text: string, name = baseName) => {
      mkdirSync(dirname(at(home, name)), { recursive: true })
      writeFileSync(at(home, name), text)
    }
    const handle = (id: string) => codexProviderHandle(id)
    const run = (id: string, launchedPath: string | undefined, targetPath: string) => {
      const h = handle(id)
      const record = {
        ...agentSessionRecordFixture(),
        provider: 'codex',
        providerHandleChain: [
          {
            linkId: 'link-1',
            handle: h,
            origin: 'created' as const,
            mintedAtFence: 1,
            observedAt: 1
          }
        ],
        accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, homeA),
        ...(launchedPath
          ? {
              launchedAccount: {
                fence: 2,
                accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, launchedPath)
              }
            }
          : {})
      }
      return codexStructuredLaunchPart({
        resolveLaunchArgs: () => [],
        savedSession: { hasProviderTurn: async () => true },
        resolveCommand: () => ({ command: 'codex', prefixArgs: [] }),
        prepareLaunchAccountHome: async () =>
          agentSessionAccountHome(CODEX_STRUCTURED_AGENT, targetPath)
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

    // A -> C -> A: A holds stale copy, C holds newer turns and a continuation segment.
    write(homeA, 'turn-1\n')
    write(homeC, 'turn-1\nturn-2-on-c\n')
    write(homeC, 'segment-on-c\n', segName)
    await run(thread, homeC, homeA)
    expect(readFileSync(at(homeA), 'utf8')).toBe('turn-1\nturn-2-on-c\n')
    expect(readFileSync(at(homeA, segName), 'utf8')).toBe('segment-on-c\n')

    // A -> B -> C: B holds latest turns written after leaving A; C receives B's history, not A's.
    const thread2 = '01a1873b-dd61-7641-926c-60dddd810888'
    const base2 = `rollout-2026-10-29T16-06-51-${thread2}.jsonl`
    const seg2 = `rollout-2026-12-17T09-00-00-${thread2}_01a23f6f-9eb9-7cc3-b286-eeb08a45e5fc.jsonl`
    write(homeA, 'turn-1\n', base2)
    write(homeB, 'turn-1\nturn-2-on-b\n', base2)
    write(homeB, 'segment-on-b\n', seg2)
    const homeD = join(root, 'd')
    await run(thread2, homeB, homeD)
    expect(readFileSync(at(homeD, base2), 'utf8')).toBe('turn-1\nturn-2-on-b\n')
    expect(readFileSync(at(homeD, seg2), 'utf8')).toBe('segment-on-b\n')

    // Unchanged account (staying on B, or unmoved on A) performs no transfer even if A diverges.
    write(homeA, 'diverged-on-a\n', base2)
    await expect(run(thread2, homeB, homeB)).resolves.toBeDefined()
    await expect(run(thread2, undefined, homeA)).resolves.toBeDefined()
    expect(readFileSync(at(homeB, base2), 'utf8')).toBe('turn-1\nturn-2-on-b\n')
    expect(readFileSync(at(homeA, base2), 'utf8')).toBe('diverged-on-a\n')
  })
})
