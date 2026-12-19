import { describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import { ProjectSecretResolver } from '../credentials/project-secrets/project-secret-resolver'
import type {
  ProjectRuntimeContextStore,
  ResolveProjectRuntimeContextArgs
} from '../runtime/project-context/project-runtime-context-resolver'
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
  it('leaves standalone bots without projectId untouched', async () => {
    const res = await resolveBotProjectRuntimeEnv({
      bot: { id: 'bot-1', skillProjects: ['repo-local'] },
      store: makeStore(),
      isOwnerTurn: true,
      resolveSecrets: makeSecretResolver()
    })
    expect(res).toEqual({ env: {}, effectiveSkillRepoIds: ['repo-local'] })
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

describe('resolveBotSessionEnv', () => {
  it('disables Claude Code auto-memory only for Claude bot sessions', async () => {
    const store = makeStore()
    const standalone = { id: 'bot-1' }

    await expect(resolveBotSessionEnv(standalone, store, 'claude')).resolves.toEqual({
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
    })
    await expect(resolveBotSessionEnv(standalone, store, 'codex')).resolves.toEqual({})
    await expect(resolveBotSessionEnv(null, store, 'claude')).resolves.toEqual({})
  })

  it('merges Claude auto-memory disable under project envVars and honors explicit overrides', async () => {
    const store = makeStore()
    await expect(
      resolveBotSessionEnv({ id: 'bot-2', projectId: 'proj_bot' }, store, 'claude')
    ).resolves.toEqual({
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      APP_ENV: 'staging'
    })

    const overrideProject: Project = {
      ...sampleProject,
      config: {
        ...sampleProject.config,
        envVars: { claude_code_disable_auto_memory: '0', APP_ENV: 'staging' }
      }
    }
    const overrideStore: ProjectRuntimeContextStore = {
      ...store,
      getProjects: () => [overrideProject]
    }
    await expect(
      resolveBotSessionEnv({ id: 'bot-2', projectId: 'proj_bot' }, overrideStore, 'claude', 'win32')
    ).resolves.toEqual({
      claude_code_disable_auto_memory: '0',
      APP_ENV: 'staging'
    })
  })
})
