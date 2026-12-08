import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { CODEX_STRUCTURED_AGENT } from '../../../codex/structured/launch/codex-structured-agent-definition'
import { composeStructuredLaunch } from './structured-agent-launch-composition'
import { assertProjectAgentAccess } from '../../../agent-launch/access/project-agent-access'

it('refuses a cold launch using the final per-session environment before it can return a process launch', async () => {
  const root = await mkdtemp(join(tmpdir(), 'access-cold-'))
  vi.stubEnv('OPENAI_API_KEY', undefined)
  try {
    const cwd = join(root, 'project'),
      home = join(root, 'account')
    await mkdir(cwd)
    await mkdir(home)
    const payload = Buffer.from(JSON.stringify({ email: 'engineer@example.org' })).toString(
      'base64url'
    )
    await writeFile(
      join(home, 'auth.json'),
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { id_token: `header.${payload}.signature` } })
    )
    const record = {
      ...agentSessionRecordFixture(),
      provider: 'codex' as const,
      providerHandleChain: [],
      accountHome: { variable: 'CODEX_HOME', path: home },
      launchDirectory: cwd
    }
    const settings = {
      projects: { project: { agents: { codex: { accountIds: ['saved'] } } } },
      accounts: {}
    }
    const policyStore = {
      getRepos: () => [{ id: 'repo', path: cwd }],
      getProjects: () => [{ id: 'project', sourceRepoIds: ['repo'] }],
      getWorktreeMeta: () => ({}),
      getSettings: () => ({
        agentAccessPolicy: settings,
        codexManagedAccounts: [
          {
            id: 'saved',
            email: 'engineer@example.org',
            managedHomePath: home,
            createdAt: 0,
            updatedAt: 0,
            lastAuthenticatedAt: 0
          }
        ]
      })
    }
    let sessionEnv: Record<string, string> = { OPENAI_API_KEY: 'synthetic-bot-key' }
    let deleted: string[] = []
    const resolve = composeStructuredLaunch(
      CODEX_STRUCTURED_AGENT,
      {
        store: {
          selectWritableRecord: () => ({ kind: 'writable', record }),
          requireWritableRecord: () => record,
          pinLaunchDirectory: async () => record
        },
        resolveWorkspacePath: async () => cwd,
        resolveBaseEnvironment: async () => ({}),
        resolveAgentEnvironment: async () => ({}),
        resolveSessionEnv: async () => sessionEnv,
        verifyLaunchAccess: async (_record, launchCwd, env) => {
          await assertProjectAgentAccess({
            store: policyStore,
            cwd: launchCwd,
            agent: 'codex',
            env
          })
          return { accountId: 'saved', enforceAccountAccess: true }
        }
      },
      async () => ({
        launch: {},
        env: { HOME: root, CODEX_HOME: home },
        inheritedEnvToDelete: deleted
      })
    )
    const request = {
      identity: {
        sessionId: record.sessionId,
        providerHandle: null,
        workspaceId: record.location.workspaceId,
        hostId: 'local',
        agent: 'codex' as const
      },
      spawnToken: 'test-spawn'
    }
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    sessionEnv = {}
    const launch = await resolve(request)
    expect(launch.accessAccountId).toBe('saved')
    expect(launch.env.CODEX_HOME).toBe(home)
    vi.stubEnv('OPENAI_API_KEY', 'synthetic-parent-key')
    await expect(resolve(request)).rejects.toThrow('could not be verified')
    deleted = ['OPENAI_API_KEY']
    expect((await resolve(request)).env.OPENAI_API_KEY).toBeUndefined()
    settings.projects.project.agents.codex.accountIds = []
    await expect(resolve(request)).rejects.toThrow('not allowed')
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
