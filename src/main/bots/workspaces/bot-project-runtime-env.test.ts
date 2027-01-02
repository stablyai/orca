import { describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '#shared/project/project-types'
import { ProjectSecretResolver } from '../../credentials/project-secrets/project-secret-resolver'
import type {
  ProjectRuntimeContextStore,
  ResolveProjectRuntimeContextArgs
} from '../../runtime/project-context/project-runtime-context-resolver'
import { botProjectChoices } from './bot-project-choices'
import {
  getBotProjectDisabledSkills,
  mergeBotEffectiveSkillRepoIds,
  resolveBotProjectRuntimeEnv
} from './bot-project-runtime-env'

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
        },
        {
          projectId: 'proj_ops',
          hostId: 'local',
          name: 'OPS_TOKEN',
          value: { kind: 'host-vault', sealedRef: 'ops' },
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

  it('merges env, granted secrets, skill repos and disabled skills across bound Projects', async () => {
    const store = makeStore()
    const opsProject: Project = {
      id: 'proj_ops',
      displayName: 'Ops',
      badgeColor: '#000000',
      sourceRepoIds: [],
      members: [{ id: 'm-ops', displayName: 'ops', kind: 'git', repoId: 'repo-ops' }],
      config: {
        envVars: { OPS_ENV: 'prod', APP_ENV: 'from-ops' },
        secretDeclarations: [{ name: 'OPS_TOKEN', required: true }],
        disabledSkills: { deploy: true }
      },
      createdAt: 1,
      updatedAt: 1
    }
    const multiStore: ProjectRuntimeContextStore = {
      getRepo: store.getRepo,
      getProjects: () => [...store.getProjects(), opsProject],
      getProjectHostSetups: store.getProjectHostSetups
    }
    const bot = {
      id: 'bot-2',
      projectId: 'proj_bot',
      projectIds: ['proj_bot', 'proj_ops'],
      projectSecretGrants: ['API_KEY', 'OPS_TOKEN'],
      skillProjects: ['repo-extra']
    }

    const resolved = await resolveBotProjectRuntimeEnv({
      bot,
      store: multiStore,
      isOwnerTurn: true,
      resolveSecrets: makeSecretResolver()
    })

    // Later Projects win on an env name both declare.
    expect(resolved.env).toMatchObject({
      APP_ENV: 'from-ops',
      OPS_ENV: 'prod',
      API_KEY: 'secret-api-value',
      OPS_TOKEN: 'secret-api-value'
    })
    expect(resolved.effectiveSkillRepoIds).toEqual([
      'repo-api',
      'repo-docs',
      'repo-ops',
      'repo-extra'
    ])
    expect(mergeBotEffectiveSkillRepoIds(bot, multiStore)).toEqual([
      'repo-api',
      'repo-docs',
      'repo-ops',
      'repo-extra'
    ])
    expect([...getBotProjectDisabledSkills(bot, multiStore)]).toEqual(['deploy'])
  })

  it('applies later bound Projects over earlier Windows environment aliases', async () => {
    const first: Project = {
      ...sampleProject,
      id: 'proj_first',
      config: { envVars: { APP_ENV: 'first' } }
    }
    const second: Project = {
      ...sampleProject,
      id: 'proj_second',
      config: { envVars: { App_Env: 'later' } }
    }
    const store: ProjectRuntimeContextStore = {
      getRepo: () => undefined,
      getProjects: () => [first, second],
      getProjectHostSetups: () => []
    }
    const bot = { id: 'bot-2', projectIds: ['proj_first', 'proj_second'] }

    const windows = await resolveBotProjectRuntimeEnv({
      bot,
      store,
      isOwnerTurn: false,
      platform: 'win32'
    })
    expect(windows.env).toEqual({ APP_ENV: 'later' })

    const posix = await resolveBotProjectRuntimeEnv({
      bot,
      store,
      isOwnerTurn: false,
      platform: 'darwin'
    })
    expect(posix.env).toEqual({ APP_ENV: 'first', App_Env: 'later' })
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
