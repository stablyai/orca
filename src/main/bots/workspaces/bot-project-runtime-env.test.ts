import { describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import { ProjectSecretResolver } from '../../credentials/project-secrets/project-secret-resolver'
import type {
  ProjectRuntimeContextStore,
  ResolveProjectRuntimeContextArgs
} from '../../runtime/project-context/project-runtime-context-resolver'
import { resolveBotProjectRuntimeEnv, resolveBotSessionEnv } from './bot-project-runtime-env'

const sampleProject: Project = {
  id: 'proj_bot',
  displayName: 'Bot Project',
  badgeColor: '#3b82f6',
  sourceRepoIds: ['repo-api'],
  members: [
    { id: 'm1', displayName: 'api', kind: 'git', repoId: 'repo-api' },
    { id: 'm2', displayName: 'docs', kind: 'git', repoId: 'repo-docs' }
  ],
  config: {
    envVars: { APP_ENV: 'staging' },
    secretDeclarations: [
      { name: 'API_KEY', required: true },
      { name: 'UNBOUND_SECRET', required: true }
    ]
  },
  createdAt: 1,
  updatedAt: 1
}

function makeStore(): ProjectRuntimeContextStore {
  const setup: ProjectHostSetup = {
    id: 'setup-1',
    projectId: 'proj_bot',
    repoId: 'repo-api',
    hostId: 'local',
    displayName: 'api',
    path: '/tmp/api',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }
  return {
    getRepo: () => undefined,
    getProjects: () => [sampleProject],
    getProjectHostSetups: () => [setup]
  }
}

function makeSecretResolver(): NonNullable<ResolveProjectRuntimeContextArgs['resolveSecrets']> {
  const resolver = new ProjectSecretResolver({
    readHostVaultSecret: async () => 'secret-api-value'
  })
  return (args) =>
    resolver.resolve({
      projectId: args.projectId,
      declarations: args.declarations,
      stage: args.stage,
      bindings: [
        {
          projectId: 'proj_bot',
          hostId: 'local',
          name: 'API_KEY',
          value: { kind: 'host-vault', sealedRef: 'api' },
          updatedAt: 1
        }
      ]
    })
}

describe('resolveBotProjectRuntimeEnv', () => {
  it('uses a read-only workspace to suppress credentials without granting that project environment', async () => {
    const store = {
      ...makeStore(),
      getProjects: () => [
        {
          ...sampleProject,
          id: 'proj_workspace',
          config: {
            ...sampleProject.config,
            secretConnectors: {
              infisical: {
                enabled: true,
                infisicalProjectId: 'fixture',
                environment: 'dev',
                path: '/'
              }
            }
          }
        },
        {
          ...sampleProject,
          config: { envVars: { BOT_SETTING: 'bot-only', INFISICAL_TOKEN: 'blocked-fixture' } }
        }
      ],
      getFolderWorkspace: (id: string) =>
        id === 'workspace-b'
          ? {
              id,
              projectId: 'proj_workspace',
              projectGroupId: 'group-b',
              executionHostId: 'local' as const
            }
          : undefined,
      getProjectHostSetups: () =>
        makeStore()
          .getProjectHostSetups()
          .map((setup) => ({ ...setup, projectId: 'proj_workspace' }))
    }
    const location = {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'repo-api::/tmp/api',
      workspaceKind: 'git-worktree'
    } as const
    const bot = { id: 'without-project' }
    for (const recordBot of [bot, null]) {
      expect(await resolveBotSessionEnv(recordBot, store, 'codex', undefined, location)).toEqual({
        env: {},
        envToDelete: ['INFISICAL_TOKEN', 'INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN']
      })
    }
    expect(
      await resolveBotSessionEnv(
        { id: 'bound-bot', projectId: 'proj_bot', projectSecretGrants: ['API_KEY'] },
        store,
        'codex',
        undefined,
        { ...location, workspaceKind: 'folder', workspaceId: 'folder:workspace-b' }
      )
    ).toEqual({
      env: { BOT_SETTING: 'bot-only' },
      envToDelete: ['INFISICAL_TOKEN', 'INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN']
    })
  })

  it('injects granted secrets only on owner turns and fails closed when a granted secret is unbound', async () => {
    const store = makeStore()
    const resolveSecrets = makeSecretResolver()

    const ownerOk = await resolveBotProjectRuntimeEnv({
      bot: {
        id: 'bot-2',
        projectId: 'proj_bot',
        projectSecretGrants: ['API_KEY'],
        skillProjects: ['repo-extra']
      },
      store,
      isOwnerTurn: true,
      resolveSecrets
    })
    expect(ownerOk.env).toEqual({ APP_ENV: 'staging', API_KEY: 'secret-api-value' })
    expect(ownerOk.effectiveSkillRepoIds).toEqual(['repo-api', 'repo-docs', 'repo-extra'])

    const nonOwner = await resolveBotProjectRuntimeEnv({
      bot: {
        id: 'bot-2',
        projectId: 'proj_bot',
        projectSecretGrants: ['API_KEY', 'UNBOUND_SECRET']
      },
      store,
      isOwnerTurn: false,
      resolveSecrets
    })
    expect(nonOwner.env).toEqual({ APP_ENV: 'staging' })

    await expect(
      resolveBotProjectRuntimeEnv({
        bot: {
          id: 'bot-2',
          projectId: 'proj_bot',
          projectSecretGrants: ['UNBOUND_SECRET']
        },
        store,
        isOwnerTurn: true,
        resolveSecrets
      })
    ).rejects.toThrow(/UNBOUND_SECRET/)
  })
})
