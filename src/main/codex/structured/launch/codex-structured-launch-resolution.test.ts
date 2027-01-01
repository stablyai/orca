import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { codexStructuredPermissionPolicy } from '#shared/agent-launch/permissions/codex-permission-policy'
import type * as Os from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, onTestFinished } from 'vitest'
import {
  agentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { launchAccountFencedError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { structuredAgentAccountRoute } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import { provenAccountId } from '../../../runtime/agent-session/records/agent-session-account-move'
import { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../../native-chat/native-chat-skill-roots'
import { CODEX_STRUCTURED_AGENT } from './codex-structured-agent-definition'
import { codexRunAccount, codexStructuredLaunchPart } from './codex-structured-launch-resolution'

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

type LaunchDeps = Partial<Parameters<typeof codexStructuredLaunchPart>[0]>
type LaunchBasis = Partial<Parameters<ReturnType<typeof codexStructuredLaunchPart>>[0]>

function launchRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-own-mcp-')))
  roots.push(root)
  state.homeDir = join(root, 'home')
  return { root, accountHome: join(root, 'account'), repo: join(root, 'repo') }
}

async function resolveLaunch(
  { accountHome, repo }: Pick<ReturnType<typeof launchRoot>, 'accountHome' | 'repo'>,
  deps: LaunchDeps = {},
  basis: LaunchBasis = {}
) {
  const environment = { ORCA_CODEX_HOME: accountHome }
  const record = {
    ...agentSessionRecordFixture(),
    provider: 'codex',
    providerHandleChain: [],
    accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountHome)
  }
  const { launch } = await codexStructuredLaunchPart({
    resolveLaunchArgs: () => [],
    savedSession: { hasProviderTurn: async () => false },
    resolveCommand: () => ({ command: 'codex', prefixArgs: [] }),
    ...deps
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
      permissionMode: 'full-access',
      readOnly: null,
      toolFree: false,
      ...basis
    },
    {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: record.location.executionHostId,
      agent: 'codex',
      providerHandle: null
    }
  )
  return launch
}

describe('codexStructuredLaunchPart', () => {
  it('drops a full access flag when the team rule arrives while the launch resolves', async () => {
    onTestFinished(() => setAgentFullAccessPolicy(() => false))
    const launch = await resolveLaunch(
      launchRoot(),
      { resolveCommand: () => ({ command: 'codex', prefixArgs: ['--yolo', '--search'] }) },
      {
        instructions: async () => {
          setAgentFullAccessPolicy(() => true)
          return null
        }
      }
    )

    expect(launch.permissionPolicy).toEqual(codexStructuredPermissionPolicy('ask'))
    expect(launch.prefixArgs).toEqual(['--search'])
    expect(launch.args).not.toContain('--yolo')
  })

  it('tells Codex an untrusted folder is untrusted only while automatic trust is off', async () => {
    const { root, accountHome, repo } = launchRoot()
    const sub = join(repo, 'packages', 'app')
    const link = join(root, 'link')
    mkdirSync(join(repo, '.git'), { recursive: true })
    mkdirSync(sub, { recursive: true })
    mkdirSync(accountHome)
    symlinkSync(repo, link, 'junction')
    const projects = async (enabled: boolean, folder: string) => {
      const launch = await resolveLaunch(
        { accountHome, repo: folder },
        {
          workspaceTrust: {
            workspaceTrustSettings: () => ({ agentWorkspaceTrustEnabled: enabled }),
            workspaceTrustRepoDecision: () => undefined
          }
        }
      )
      return launch.threadConfig?.projects
    }
    const config = join(accountHome, 'config.toml')
    const untrusted = { trust_level: 'untrusted' }

    await expect(projects(true, repo)).resolves.toBeUndefined()
    // No config yet, then one that can't be parsed.
    await expect(projects(false, repo)).resolves.toMatchObject({ [repo]: untrusted })
    writeFileSync(config, `[projects.${JSON.stringify(repo)}\ntrust_level = "trusted"\n`)
    await expect(projects(false, link)).resolves.toMatchObject({
      [link]: untrusted,
      [repo]: untrusted
    })
    // Codex takes a subfolder's trust from its checkout root.
    writeFileSync(config, `[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`)
    await expect(projects(false, repo)).resolves.toBeUndefined()
    await expect(projects(false, sub)).resolves.toBeUndefined()
  })

  it('preserves managed and system Codex account bindings when pinning a worker fork while desktop selection switched', async () => {
    const { root, repo } = launchRoot()
    const accountAHome = join(root, 'codex-acct-a')
    const accountBHome = join(root, 'codex-acct-b')
    const systemHome = join(root, 'codex-system')
    mkdirSync(repo, { recursive: true })
    mkdirSync(accountAHome, { recursive: true })
    mkdirSync(accountBHome, { recursive: true })
    mkdirSync(systemHome, { recursive: true })

    const checkNamed = vi.fn(async () => {})
    const prepareLaunchAccountHome = vi.fn(
      async (
        _record: unknown,
        _dir: string,
        _fence?: AgentSessionAccountHome,
        target?: { accountId: string | null }
      ) => {
        if (!target) {
          // Desktop selection switched to managed account B.
          return {
            home: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountBHome),
            route: 'managed' as const,
            accountId: 'acct-b'
          }
        }
        if (target.accountId === 'acct-a') {
          return {
            home: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountAHome),
            route: 'managed' as const,
            accountId: 'acct-a',
            checkNamed
          }
        }
        if (target.accountId === null) {
          return {
            home: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, systemHome),
            route: 'system' as const,
            checkNamed
          }
        }
        throw launchAccountFencedError()
      }
    )

    // 1. Pinned managed source account A keeps A's route + accountId and satisfies provenAccountId / account-move.
    const managedForkRecord = {
      ...agentSessionRecordFixture(),
      provider: 'codex',
      providerHandleChain: [],
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountAHome),
      forkedFrom: {
        sessionId: 'parent-codex-worker',
        itemId: '',
        childBoundary: { kind: 'start' as const },
        plainName: true as const,
        pinnedAccountHome: true as const,
        pinnedAccountId: 'acct-a'
      }
    }
    const managedLaunch = await resolveLaunch(
      { accountHome: accountAHome, repo },
      { prepareLaunchAccountHome },
      { record: managedForkRecord }
    )
    expect(prepareLaunchAccountHome).toHaveBeenCalledTimes(1)
    expect(prepareLaunchAccountHome.mock.calls[0]?.[3]?.accountId).toBe('acct-a')
    expect(managedLaunch.codexHome).toBe(accountAHome)
    expect(managedLaunch.launchAccount).toEqual({
      route: 'managed',
      accountId: 'acct-a',
      codexHome: accountAHome
    })
    const proof = codexRunAccount(managedLaunch)
    expect(proof).toMatchObject({
      kind: 'fresh',
      route: 'managed',
      accountId: 'acct-a',
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountAHome)
    })
    const launchedRecord = {
      ...managedForkRecord,
      launchedAccount: {
        accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, accountAHome),
        route: 'managed' as const,
        accountId: 'acct-a',
        fence: 1
      }
    }
    expect(provenAccountId(launchedRecord)).toBe('acct-a')
    expect(
      structuredAgentAccountRoute(launchedRecord, {
        executionHostId: launchedRecord.location.executionHostId,
        provider: 'codex',
        hostCredentials: true,
        live: false,
        selectedId: 'acct-b',
        autoSwitch: false,
        availability: new Map([
          ['acct-a', 'available'],
          ['acct-b', 'available']
        ]),
        attempt: { accountId: 'acct-b' }
      })
    ).toEqual({ kind: 'account', accountId: 'acct-b' })

    // 2. Pinned System account (pinnedAccountId: null) prepares System without leaking B.
    const systemForkRecord = {
      ...managedForkRecord,
      accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, systemHome),
      forkedFrom: { ...managedForkRecord.forkedFrom, pinnedAccountId: null }
    }
    const systemLaunch = await resolveLaunch(
      { accountHome: systemHome, repo },
      { prepareLaunchAccountHome },
      { record: systemForkRecord }
    )
    expect(systemLaunch.codexHome).toBe(systemHome)
    expect(systemLaunch.launchAccount).toEqual({
      route: 'system',
      codexHome: systemHome
    })

    // 3. Missing/unavailable pinned account fails closed instead of falling back to desktop B.
    const missingForkRecord = {
      ...managedForkRecord,
      forkedFrom: { ...managedForkRecord.forkedFrom, pinnedAccountId: 'acct-deleted' }
    }
    await expect(
      resolveLaunch(
        { accountHome: accountAHome, repo },
        { prepareLaunchAccountHome },
        { record: missingForkRecord }
      )
    ).rejects.toThrow()

    // 4. Unproven pinned fork (no pinnedAccountId) stays on source home without calling desktop selection.
    prepareLaunchAccountHome.mockClear()
    const unprovenForkRecord = {
      ...managedForkRecord,
      forkedFrom: {
        sessionId: 'parent-codex-worker',
        itemId: '',
        childBoundary: { kind: 'start' as const },
        plainName: true as const,
        pinnedAccountHome: true as const
      }
    }
    const unprovenLaunch = await resolveLaunch(
      { accountHome: accountAHome, repo },
      { prepareLaunchAccountHome },
      { record: unprovenForkRecord }
    )
    expect(prepareLaunchAccountHome).not.toHaveBeenCalled()
    expect(unprovenLaunch.codexHome).toBe(accountAHome)
  })
})
