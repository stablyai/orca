import { describe, expect, it, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import { ProjectSecretResolver } from '../../credentials/project-secrets/project-secret-resolver'
import {
  resolveProjectRuntimeContext,
  type ProjectRuntimeContextStore,
  type ResolveProjectRuntimeContextArgs
} from './project-runtime-context-resolver'

const sampleProject: Project = {
  id: 'proj_acme',
  displayName: 'Acme Platform',
  badgeColor: '#3b82f6',
  sourceRepoIds: ['repo-api'],
  members: [
    { id: 'm1', displayName: 'api', kind: 'git', repoId: 'repo-api' },
    { id: 'm2', displayName: 'docs', kind: 'git', repoId: 'repo-docs' }
  ],
  config: {
    envVars: {
      APP_ENV: 'development',
      PATH: '/should-be-blocked'
    },
    secretDeclarations: [
      { name: 'NPM_TOKEN', required: true, stage: 'both' },
      { name: 'DATABASE_URL', required: true, stage: 'runtime' },
      { name: 'DEPLOY_KEY', required: true, stage: 'runtime' }
    ],
    mcpServers: {
      linear: { enabled: true, command: 'npx', args: ['-y', '@linear/mcp'] }
    },
    disabledSkills: { 'legacy-skill': true },
    instructionsPath: 'AGENTS.md'
  },
  createdAt: 1,
  updatedAt: 1
}

function makeStore(): ProjectRuntimeContextStore {
  const setup: ProjectHostSetup = {
    id: 'setup-1',
    projectId: 'proj_acme',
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
    readHostVaultSecret: async (ref) => `val:${ref}`
  })
  return (args) =>
    resolver.resolve({
      projectId: args.projectId,
      declarations: args.declarations,
      stage: args.stage,
      bindings: [
        {
          projectId: 'proj_acme',
          hostId: 'local',
          name: 'NPM_TOKEN',
          value: { kind: 'host-vault', sealedRef: 'npm' },
          updatedAt: 1
        },
        {
          projectId: 'proj_acme',
          hostId: 'local',
          name: 'DATABASE_URL',
          value: { kind: 'host-vault', sealedRef: 'db' },
          updatedAt: 1
        }
      ]
    })
}

describe('resolveProjectRuntimeContext', () => {
  it('enforces bot principal grants on owner turns and injects zero secrets on non-owner turns', async () => {
    const store = makeStore()
    const resolveSecrets = makeSecretResolver()

    const nonOwner = await resolveProjectRuntimeContext({
      store,
      projectId: 'proj_acme',
      principal: { kind: 'bot', isOwnerTurn: false, secretGrants: ['DATABASE_URL'] },
      resolveSecrets
    })
    expect(nonOwner.env).toEqual({ APP_ENV: 'development' })
    expect(nonOwner.missingRequiredSecrets).toEqual([])
    expect(nonOwner.primaryMemberRepoIds).toEqual(['repo-api', 'repo-docs'])
    expect(Object.keys(nonOwner.mcpServers)).toEqual(['linear'])

    const owner = await resolveProjectRuntimeContext({
      store,
      projectId: 'proj_acme',
      principal: { kind: 'bot', isOwnerTurn: true, secretGrants: ['DATABASE_URL', 'DEPLOY_KEY'] },
      resolveSecrets
    })
    expect(owner.env).toEqual({
      APP_ENV: 'development',
      DATABASE_URL: 'val:db'
    })
    expect(owner.missingRequiredSecrets).toEqual(['DEPLOY_KEY'])
  })

  it('filters runtime-only secrets out of build stage and respects timeout budget', async () => {
    const store = makeStore()
    const resolveSecrets = makeSecretResolver()

    const buildCtx = await resolveProjectRuntimeContext({
      store,
      repoId: 'repo-api',
      principal: { kind: 'user-terminal' },
      stage: 'build',
      resolveSecrets
    })
    expect(buildCtx.env).toEqual({
      APP_ENV: 'development',
      NPM_TOKEN: 'val:npm'
    })
    expect(buildCtx.missingRequiredSecrets).toEqual([])

    vi.useFakeTimers()
    try {
      const pending = resolveProjectRuntimeContext({
        store,
        repoId: 'repo-api',
        principal: { kind: 'user-terminal' },
        timeoutMs: 15,
        resolveSecrets: () => new Promise(() => undefined)
      })
      await vi.advanceTimersByTimeAsync(20)
      const timedOutCtx = await pending
      expect(timedOutCtx.timedOut).toBe(true)
      expect(timedOutCtx.env).toEqual({ APP_ENV: 'development' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('omits sealed project secrets from agent environments while keeping them in user terminals', async () => {
    const sealedProject: Project = {
      ...sampleProject,
      config: {
        ...sampleProject.config,
        secretDeclarations: [
          { name: 'NPM_TOKEN', required: true, stage: 'both', agentExposure: 'direct' },
          { name: 'DATABASE_URL', required: true, stage: 'runtime', agentExposure: 'sealed' }
        ]
      }
    }
    const store: ProjectRuntimeContextStore = {
      ...makeStore(),
      getProjects: () => [sealedProject]
    }
    const resolveSecrets = makeSecretResolver()

    const agentCtx = await resolveProjectRuntimeContext({
      store,
      projectId: 'proj_acme',
      principal: { kind: 'agent' },
      resolveSecrets
    })
    expect(agentCtx.env).toEqual({ APP_ENV: 'development', NPM_TOKEN: 'val:npm' })
    expect(agentCtx.env.DATABASE_URL).toBeUndefined()

    const userCtx = await resolveProjectRuntimeContext({
      store,
      projectId: 'proj_acme',
      principal: { kind: 'user-terminal' },
      resolveSecrets
    })
    expect(userCtx.env).toEqual({
      APP_ENV: 'development',
      NPM_TOKEN: 'val:npm',
      DATABASE_URL: 'val:db'
    })
  })
})
