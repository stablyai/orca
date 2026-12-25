import { setAgentFullAccessPolicy } from '../../../../shared/agent-launch/permissions/agent-full-access-policy'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { codexStructuredPermissionPolicy } from '../../../../shared/agent-launch/permissions/codex-permission-policy'
import type * as Os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, onTestFinished } from 'vitest'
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

  it('drops a full access flag when the team rule arrives while the launch resolves', async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-own-mcp-'))
    roots.push(root)
    state.homeDir = join(root, 'home')
    const accountHome = join(root, 'account')
    const repo = join(root, 'repo')
    const environment = { ORCA_CODEX_HOME: accountHome }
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

    onTestFinished(() => setAgentFullAccessPolicy(() => false))
    const { launch } = await codexStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => ({ command: 'codex', prefixArgs: ['--yolo', '--search'] })
    })(
      {
        record,
        launchDirectory: async () => repo,
        baseEnvironment: async () => environment,
        launchEnv: () => ({}),
        environment: async () => environment,
        visuals: async () => null,
        instructions: async () => {
          setAgentFullAccessPolicy(() => true)
          return null
        },
        toolServers: async () => SessionMcpTools.none,
        linkedSkills: async () => NO_LINKED_SKILLS,
        ownSkills: async () => [],
        linkedSkillsRefused: () => {},
        commandSettings: () => ({}),
        permissionMode: 'full-access',
        readOnly: null,
        toolFree: false
      },
      identity
    )

    expect(launch.permissionPolicy).toEqual(codexStructuredPermissionPolicy('ask'))
    expect(launch.prefixArgs).toEqual(['--search'])
    expect(launch.args).not.toContain('--yolo')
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
    expect(freshLook.launch.args.slice(-3)).toEqual(['-c', 'features.plugins=false', 'app-server'])

    const retryLook = await resolve('look-around', 'thr-ephemeral-1')
    expect(retryLook.launch.ephemeral).toBe(true)
    expect(retryLook.launch.supersedeIfUnsaved).toBe(true)

    const normal = await resolve(null, 'thr-normal-1')
    expect(normal.launch.ephemeral).toBeUndefined()
    expect(normal.launch.supersedeIfUnsaved).toBeUndefined()
    expect(normal.launch.args).not.toContain('features.plugins=false')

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

  it("keeps a passively reattached bot's tools on the daemon front, so its next send reuses the agent", async () => {
    const root = mkdtempSync(join(tmpdir(), 'codex-passive-bot-'))
    roots.push(root)
    state.homeDir = join(root, 'home')
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'codex',
      providerHandleChain: [],
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, join(root, 'account'))
    }
    const { launch } = await codexStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => ({ command: 'codex', prefixArgs: [] })
    })(
      {
        record,
        start: { startedFor: undefined, passive: true, current: () => true },
        launchDirectory: async () => root,
        baseEnvironment: async () => ({}),
        launchEnv: () => ({}),
        environment: async () => ({}),
        visuals: async () => null,
        instructions: async () => null,
        toolServers: (relays) =>
          SessionMcpTools.for(
            {
              grant: async () => ({
                origin: 'http://127.0.0.1:1',
                token: 'bot-token',
                identity: 'bot-identity',
                ...(relays ? { front: 'daemon-start' } : {})
              })
            },
            { bot: { botId: 'bot-1', folder: root }, agent: 'codex' },
            {}
          ),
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
        providerHandle: null
      }
    )

    expect(launch.appBoundGrants).toBeUndefined()
  })
})
