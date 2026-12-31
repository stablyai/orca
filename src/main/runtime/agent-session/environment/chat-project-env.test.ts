import { expect, it, onTestFinished, vi } from 'vitest'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { projectHostSetupProjectionFromRepos } from '#shared/project/host-setup/project-host-setup-projection'
import { composeWorktreeId } from '#shared/worktree/id'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '#shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { defaultAgyUnifiedLogin } from '../../../antigravity/credentials/native-credential-slot'
import { resolveBotSessionEnv } from '../../../bots/workspaces/bot-project-runtime-env'
import {
  mergeSessionEnvironment,
  sealStructuredLaunchChildAsync
} from './structured-session-child-env'
import { resolveChatProjectEnv } from './chat-project-env'

function projectFixture(envVars: Record<string, string>) {
  const repo = { id: 'api', displayName: 'API', path: '/projects/api', badgeColor: '', addedAt: 1 }
  const { projects, setups } = projectHostSetupProjectionFromRepos([repo])
  const store = partialRuntimeStore({
    getRepo: () => repo,
    getRepos: () => [repo],
    getProjects: () => projects.map((project) => ({ ...project, config: { envVars } })),
    getProjectHostSetups: () => [...setups]
  })
  const record = agentSessionRecordFixture()
  const worktreeId = composeWorktreeId(repo.id, repo.path)
  record.location.workspaceId = worktreeId
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const read = () =>
    resolveChatProjectEnv(record, store, () => [], { read: () => db, path: () => ':memory:' })
  return { read, store, projectId: projects[0].id, record, worktreeId, db }
}

it('scrubs inherited Infisical credentials for the physical project workspace on this host', async () => {
  const repo = { id: 'api', displayName: 'API', path: '/projects/api', badgeColor: '', addedAt: 1 }
  const { projects, setups } = projectHostSetupProjectionFromRepos([repo])
  const folder: FolderWorkspace = {
    id: 'task-folder',
    projectId: projects[0].id,
    projectGroupId: 'group',
    name: 'Task',
    folderPath: '/projects/task',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  }
  let enabled = true
  let groupHost: 'local' | 'runtime:other' = 'local'
  const store = partialRuntimeStore({
    getFolderWorkspace: (id) => (id === folder.id ? folder : undefined),
    getProjectGroups: () => [
      {
        id: 'group',
        name: 'Group',
        parentPath: null,
        executionHostId: groupHost,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    getProjectHostSetups: () => [...setups],
    getProjects: () =>
      projects.map((project) => ({
        ...project,
        config: {
          secretConnectors: {
            infisical: { enabled, infisicalProjectId: 'fixture', environment: 'dev', path: '/' }
          }
        }
      }))
  })
  const record = agentSessionRecordFixture()
  const inherited = {
    INFISICAL_TOKEN: 'synthetic',
    INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: 'synthetic',
    KEEP: 'value'
  }
  async function resolve(workspaceId: string, workspaceKind: 'folder' | 'git-worktree') {
    record.location.workspaceId = workspaceId
    record.location.workspaceKind = workspaceKind
    const envToDelete: string[] = []
    const sessionEnv = await resolveChatProjectEnv(
      record,
      store,
      () => [],
      {
        read: () => {
          throw new Error('Exclusions must not require secret authority')
        },
        path: () => ':memory:'
      },
      envToDelete
    )
    expect(sessionEnv).toEqual({})
    const { env } = await sealStructuredLaunchChildAsync({
      agent: 'antigravity',
      sessionId: 'fixture',
      spawnToken: 'fixture',
      env: { ...inherited },
      explicitLaunchEnv: {},
      inheritedEnvToDelete: [],
      sessionEnv,
      sessionEnvToDelete: envToDelete
    })
    return {
      INFISICAL_TOKEN: env.INFISICAL_TOKEN,
      INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: env.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN,
      KEEP: env.KEEP
    }
  }
  const scrubbed = {
    INFISICAL_TOKEN: undefined,
    INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: undefined,
    KEEP: 'value'
  }
  expect(await resolve(folderWorkspaceKey(folder.id), 'folder')).toEqual(scrubbed)
  expect(
    await resolve(
      personWorkspaceKey({ folderWorkspaceId: folder.id, botId: 'bot', accountId: 'person' }),
      'folder'
    )
  ).toEqual(scrubbed)
  expect(
    await resolve(worktreeWorkspaceKey(composeWorktreeId(repo.id, repo.path)), 'git-worktree')
  ).toEqual(scrubbed)
  expect(await resolve(composeWorktreeId(repo.id, repo.path), 'git-worktree')).toEqual(scrubbed)
  enabled = false
  expect(await resolve(folderWorkspaceKey(folder.id), 'folder')).toEqual(inherited)
  enabled = true
  groupHost = 'runtime:other'
  expect(await resolve(folderWorkspaceKey(folder.id), 'folder')).toEqual(inherited)
})

it('scrubs Infisical credentials when the connector is enabled during chat env resolution', async () => {
  const repo = { id: 'api', displayName: 'API', path: '/projects/api', badgeColor: '', addedAt: 1 }
  const { projects, setups } = projectHostSetupProjectionFromRepos([repo])
  let enabled = false
  const store = partialRuntimeStore({
    getRepo: () => repo,
    getRepos: () => [repo],
    getProjectHostSetups: () => [...setups],
    getProjects: () =>
      projects.map((project) => ({
        ...project,
        config: {
          envVars: { KEEP_PROJECT: 'value' },
          secretConnectors: {
            infisical: { enabled, infisicalProjectId: 'fixture', environment: 'dev', path: '/' }
          }
        }
      }))
  })
  const record = agentSessionRecordFixture()
  record.location.workspaceId = composeWorktreeId(repo.id, repo.path)
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const envToDelete: string[] = []
  const sessionEnv = await resolveChatProjectEnv(
    record,
    store,
    () => [],
    {
      read: () => {
        enabled = true
        return db
      },
      path: () => ':memory:'
    },
    envToDelete
  )
  expect(sessionEnv).toEqual({ KEEP_PROJECT: 'value' })
  const { env } = await sealStructuredLaunchChildAsync({
    agent: 'antigravity',
    sessionId: 'fixture',
    spawnToken: 'fixture',
    env: {
      INFISICAL_TOKEN: 'synthetic',
      INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: 'synthetic',
      KEEP: 'value'
    },
    explicitLaunchEnv: {},
    inheritedEnvToDelete: [],
    sessionEnv,
    sessionEnvToDelete: envToDelete
  })
  expect(env.INFISICAL_TOKEN).toBeUndefined()
  expect(env.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN).toBeUndefined()
  expect(env.KEEP).toBe('value')
})

it('keeps project defaults out of other users and workers in the same checkout', async () => {
  const { read, record, worktreeId, db } = projectFixture({ API_TOKEN: 'fixture' })
  expect(await read()).toEqual({ API_TOKEN: 'fixture' })
  const { sessionId } = record
  const handle = mintStructuredWorkerHandle()
  structuredWorkerIdentities.register({
    handle,
    sessionId,
    worktreeId,
    agent: 'claude',
    paneKey: mintStructuredWorkerPaneKey(sessionId),
    processIncarnation: structuredWorkerProcessIncarnation(sessionId),
    hostScope: { kind: 'local', hostId: 'local' }
  })
  try {
    expect(await read()).toEqual({})
  } finally {
    structuredWorkerIdentities.forget(handle)
  }
  db.botConversationActsFor.recordBotConversationActsFor(sessionId, {
    actsFor: [
      { kind: 'person', source: 'orca', userId: 'teammate', role: 'member', workspaceId: null }
    ]
  })
  expect(await read()).toEqual({})
})

function startOrca(inherited?: string) {
  vi.stubEnv('AGY_UNIFIED_LOGIN', inherited)
  vi.stubEnv('ORCA_AGY_LOGIN_DEFAULT', inherited)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  defaultAgyUnifiedLogin(process.env)
}

it('lets a project override a login default inherited by a child Orca process', () => {
  startOrca('1')
  const base = { AGY_UNIFIED_LOGIN: process.env.AGY_UNIFIED_LOGIN ?? '' }
  const project = { AGY_UNIFIED_LOGIN: '0' }
  expect(mergeSessionEnvironment(project, base, []).env.AGY_UNIFIED_LOGIN).toBe('0')
})

it.each(['chat', 'bot'])(
  'lets a project override the inherited login default in a %s',
  async (kind) => {
    startOrca()
    expect(process.env.ORCA_AGY_LOGIN_DEFAULT).toBe('1')
    const { read, store, projectId } = projectFixture({ AGY_UNIFIED_LOGIN: '0' })
    const { env: project, envToDelete } =
      kind === 'bot'
        ? await resolveBotSessionEnv({ id: 'bot', projectId }, store, 'antigravity', undefined)
        : { env: await read(), envToDelete: [] }
    const base = { AGY_UNIFIED_LOGIN: process.env.AGY_UNIFIED_LOGIN ?? '' }
    expect(mergeSessionEnvironment(project, base, envToDelete).env.AGY_UNIFIED_LOGIN).toBe('0')
    expect(
      mergeSessionEnvironment(project, base, envToDelete, 'win32', { agy_unified_login: '1' }).env
        .AGY_UNIFIED_LOGIN
    ).toBe('1')
  }
)

it('keeps an explicit agent login when sealing a child with a different project login', async () => {
  startOrca()
  const { env } = await sealStructuredLaunchChildAsync({
    agent: 'antigravity',
    sessionId: 'session',
    spawnToken: 'token',
    env: { AGY_UNIFIED_LOGIN: '1' },
    inheritedEnvToDelete: [],
    explicitLaunchEnv: { AGY_UNIFIED_LOGIN: '1' },
    sessionEnv: { AGY_UNIFIED_LOGIN: '0' }
  })
  expect(env.AGY_UNIFIED_LOGIN).toBe('1')
})
