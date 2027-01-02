import { describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import { ProjectSecretResolver } from '../../credentials/project-secrets/project-secret-resolver'
import type {
  ProjectRuntimeContextStore,
  ResolveProjectRuntimeContextArgs
} from '../../runtime/project-context/project-runtime-context-resolver'
import { botProjectChoices } from './bot-project-choices'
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
  it('injects granted project secrets into the bot session env and fails closed when unbound', async () => {
    const store = makeStore()
    const resolveSecrets = makeSecretResolver()

    const withGrant = await resolveBotSessionEnv(
      {
        id: 'bot-2',
        projectId: 'proj_bot',
        projectSecretGrants: ['API_KEY']
      },
      store,
      'antigravity',
      undefined,
      process.platform,
      resolveSecrets
    )
    expect(withGrant).toEqual({ APP_ENV: 'staging', API_KEY: 'secret-api-value' })

    const withoutGrant = await resolveBotSessionEnv(
      {
        id: 'bot-2',
        projectId: 'proj_bot',
        projectSecretGrants: []
      },
      store,
      'antigravity',
      undefined,
      process.platform,
      resolveSecrets
    )
    expect(withoutGrant).toEqual({ APP_ENV: 'staging' })

    await expect(
      resolveBotSessionEnv(
        {
          id: 'bot-2',
          projectId: 'proj_bot',
          projectSecretGrants: ['UNBOUND_SECRET']
        },
        store,
        'antigravity',
        undefined,
        process.platform,
        resolveSecrets
      )
    ).rejects.toThrow(/UNBOUND_SECRET/)
  })
})

it('tells a teammate only of projects on this computer, and never a value', () => {
  const setup = makeStore().getProjectHostSetups()[0]
  const elsewhere = { ...sampleProject, id: 'proj_ssh', displayName: 'Elsewhere' }
  const read = (projectId?: string) =>
    botProjectChoices(
      { projectId },
      [sampleProject, elsewhere],
      [setup, { ...setup, id: 'setup-2', projectId: 'proj_ssh', hostId: 'ssh:target-1' }],
      []
    )
  const drawn = { id: 'proj_bot', displayName: 'Bot Project', badgeColor: '#3b82f6' }
  expect(read()).toEqual({ projects: [drawn], repos: [] })
  const secretDeclarations = [{ name: 'API_KEY' }, { name: 'UNBOUND_SECRET' }]
  expect(read('proj_bot').projects).toEqual([{ ...drawn, config: { secretDeclarations } }])
  // The one the owner gave it is named wherever it is.
  expect(read('proj_ssh').projects.map(({ id }) => id)).toEqual(['proj_bot', 'proj_ssh'])
})
