import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import { matchSecretPathScopeSpecificity } from '../../../shared/project/secrets/secret-scope-matching'
import { GlobalSecretsConfigStore } from '../../credentials/project-secrets/global-secrets-store'
import { ProjectSecretResolver } from '../../credentials/project-secrets/project-secret-resolver'
import { mergeSecretDeclarations } from '../../credentials/project-secrets/project-runtime-secret-env'
import {
  mergeLayeredPlainAndSecretEnv,
  resolveLayeredPlainEnvVarsWithSpecificity,
  resolveLayeredSecrets
} from '../../credentials/project-secrets/scoped-secret-resolution'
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

  it('enforces anchored path containment, scoped declaration merging, cross-type precedence, and shadowed readiness', async () => {
    expect(
      matchSecretPathScopeSpecificity('/repo/apps/backend/src', 'apps/backend', ['/repo'])
    ).toBe(2)
    expect(
      matchSecretPathScopeSpecificity('/repo/apps/backend/../../frontend', 'apps/backend', [
        '/repo'
      ])
    ).toBe(-1)
    expect(
      matchSecretPathScopeSpecificity('/repo/other/apps/backend', 'apps/backend', ['/repo'])
    ).toBe(-1)

    const mergedDecls = mergeSecretDeclarations(
      [
        { name: 'TOKEN', pathScope: 'apps/api', required: true },
        { name: 'TOKEN', pathScope: 'apps/web', required: false }
      ],
      undefined
    )
    expect(mergedDecls.map((d) => d.pathScope)).toEqual(['apps/api', 'apps/web'])

    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async (ref) => `val:${ref}`
    })
    const layeredSecrets = await resolveLayeredSecrets({
      projectId: 'proj_acme',
      globalDeclarations: [
        { name: 'TOKEN', required: true },
        { name: 'SHADOWED', required: true }
      ],
      projectDeclarations: [{ name: 'SHADOWED', required: true }],
      stage: 'runtime',
      cwd: '/repo/apps/api',
      projectRoots: ['/repo'],
      resolveFn: (args) =>
        resolver.resolve({
          ...args,
          bindings: [
            {
              projectId: '__global__',
              hostId: 'local',
              name: 'TOKEN',
              value: { kind: 'host-vault', sealedRef: 'global-tok' },
              updatedAt: 1
            },
            {
              projectId: 'proj_acme',
              hostId: 'local',
              name: 'SHADOWED',
              value: { kind: 'host-vault', sealedRef: 'proj-shadowed' },
              updatedAt: 1
            }
          ]
        })
    })
    expect(layeredSecrets.entries.find((e) => e.name === 'SHADOWED')?.status).toBe('resolved')
    expect(layeredSecrets.entries.filter((e) => e.name === 'SHADOWED')).toHaveLength(1)

    const layeredPlain = resolveLayeredPlainEnvVarsWithSpecificity({
      projectEnvVars: { TOKEN: 'project-plain', PLAIN_ONLY: 'keep' },
      cwd: '/repo/apps/api',
      projectRoots: ['/repo']
    })
    const combined = mergeLayeredPlainAndSecretEnv(layeredPlain, layeredSecrets)
    expect(combined.env).toEqual({
      TOKEN: 'project-plain',
      PLAIN_ONLY: 'keep',
      SHADOWED: 'val:proj-shadowed'
    })
  })

  it('propagates corrupt global secrets file errors instead of returning an empty store', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-global-secrets-'))
    try {
      const missingStore = new GlobalSecretsConfigStore(path.join(tmpDir, 'missing.json'))
      expect(await missingStore.read()).toEqual({
        version: 1,
        envVars: {},
        secretDeclarations: []
      })
      const corruptPath = path.join(tmpDir, 'corrupt.json')
      await fs.writeFile(corruptPath, '{not-json', 'utf8')
      const corruptStore = new GlobalSecretsConfigStore(corruptPath)
      await expect(corruptStore.read()).rejects.toThrow()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('applies Global plain vars and eligible Global secrets when no project resolves', async () => {
    const resolver = new ProjectSecretResolver({
      readHostVaultSecret: async (ref) => `val:${ref}`
    })
    const result = await resolveProjectRuntimeContext({
      store: undefined,
      principal: { kind: 'agent' },
      resolveSecrets: (args) =>
        resolver.resolve({
          projectId: args.projectId,
          declarations: args.declarations,
          stage: args.stage,
          bindings: [
            {
              projectId: '__global__',
              hostId: 'local',
              name: 'DIRECT_TOKEN',
              value: { kind: 'host-vault', sealedRef: 'ref-direct' },
              updatedAt: 1
            },
            {
              projectId: '__global__',
              hostId: 'local',
              name: 'SEALED_TOKEN',
              value: { kind: 'host-vault', sealedRef: 'ref-sealed' },
              updatedAt: 1
            }
          ]
        }),
      globalSecrets: {
        envVars: { GLOBAL_PLAIN: 'hello-world' },
        secretDeclarations: [
          { name: 'DIRECT_TOKEN', required: true, agentExposure: 'direct' },
          { name: 'SEALED_TOKEN', required: true, agentExposure: 'sealed' }
        ]
      }
    })
    expect(result.project).toBeNull()
    expect(result.env).toEqual({
      GLOBAL_PLAIN: 'hello-world',
      DIRECT_TOKEN: 'val:ref-direct'
    })
    expect(result.missingRequiredSecrets).toEqual([])
  })
})
