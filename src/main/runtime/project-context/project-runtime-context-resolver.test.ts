import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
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

  it('fails closed on required disallowed secret names and logs omitted invalid envVars', async () => {
    const legacyProject: Project = {
      ...sampleProject,
      id: 'proj_legacy_invalid',
      config: {
        envVars: {
          APP_ENV: 'development',
          'APP LABEL': 'legacy-value'
        },
        secretDeclarations: [{ name: 'BUILD TOKEN', required: true, stage: 'runtime' }]
      }
    }
    const store: ProjectRuntimeContextStore = {
      getRepo: () => undefined,
      getProjects: () => [legacyProject],
      getProjectHostSetups: () => []
    }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const owner = await resolveProjectRuntimeContext({
        store,
        projectId: 'proj_legacy_invalid',
        principal: { kind: 'bot', isOwnerTurn: true, secretGrants: ['BUILD TOKEN'] },
        resolveSecrets: makeSecretResolver()
      })
      expect(owner.env).toEqual({ APP_ENV: 'development' })
      expect(owner.failedRequiredSecrets).toEqual([
        { name: 'BUILD TOKEN', error: 'Disallowed secret environment variable name: "BUILD TOKEN"' }
      ])
      expect(warnSpy).toHaveBeenCalledWith(
        '[project-runtime-context] omitted disallowed project envVars',
        expect.objectContaining({
          projectId: 'proj_legacy_invalid',
          keys: ['APP LABEL']
        })
      )

      const omittedRequiredProject: Project = {
        ...sampleProject,
        id: 'proj_omitted_required',
        config: {
          secretDeclarations: [{ name: 'BUILD TOKEN' }]
        }
      }
      const agentCtx = await resolveProjectRuntimeContext({
        store: {
          getRepo: () => undefined,
          getProjects: () => [omittedRequiredProject],
          getProjectHostSetups: () => []
        },
        projectId: 'proj_omitted_required',
        principal: { kind: 'agent' },
        resolveSecrets: makeSecretResolver()
      })
      expect(agentCtx.failedRequiredSecrets).toEqual([
        { name: 'BUILD TOKEN', error: 'Disallowed secret environment variable name: "BUILD TOKEN"' }
      ])

      const paddedProject: Project = {
        ...sampleProject,
        id: 'proj_padded_grant',
        config: {
          secretDeclarations: [{ name: ' BUILD_TOKEN ', required: true }]
        }
      }
      const paddedOwner = await resolveProjectRuntimeContext({
        store: {
          getRepo: () => undefined,
          getProjects: () => [paddedProject],
          getProjectHostSetups: () => []
        },
        projectId: 'proj_padded_grant',
        principal: { kind: 'bot', isOwnerTurn: true, secretGrants: [' BUILD_TOKEN '] },
        resolveSecrets: makeSecretResolver()
      })
      expect(paddedOwner.failedRequiredSecrets).toEqual([
        {
          name: ' BUILD_TOKEN ',
          error: 'Disallowed secret environment variable name: " BUILD_TOKEN "'
        }
      ])

      const repoDir = mkdtempSync(join(tmpdir(), 'orca-yaml-disallowed-secret-'))
      try {
        writeFileSync(
          join(repoDir, 'orca.yaml'),
          'secrets:\n  - name: BUILD TOKEN\n    required: true\n    stage: runtime\n  - invalid-lowercase-name\n'
        )
        const yamlProject: Project = {
          ...sampleProject,
          id: 'proj_yaml_invalid',
          members: [{ id: 'm1', displayName: 'api', kind: 'git', repoId: 'repo-yaml' }],
          config: {}
        }
        const yamlRepo: Repo = {
          id: 'repo-yaml',
          path: repoDir,
          displayName: 'api',
          badgeColor: '#3b82f6',
          addedAt: 1
        }
        let resolveCalled = false
        const baseResolver = makeSecretResolver()
        const yamlOwner = await resolveProjectRuntimeContext({
          store: {
            getRepo: (id) => (id === 'repo-yaml' ? yamlRepo : undefined),
            getProjects: () => [yamlProject],
            getProjectHostSetups: () => []
          },
          projectId: 'proj_yaml_invalid',
          principal: {
            kind: 'bot',
            isOwnerTurn: true,
            secretGrants: ['BUILD TOKEN', 'invalid-lowercase-name']
          },
          resolveSecrets: (params) => {
            resolveCalled = true
            return baseResolver(params)
          }
        })
        expect(resolveCalled).toBe(false)
        expect(yamlOwner.env).toEqual({})
        expect(yamlOwner.failedRequiredSecrets).toEqual([
          {
            name: 'BUILD TOKEN',
            error: 'Disallowed secret environment variable name: "BUILD TOKEN"'
          },
          {
            name: 'invalid-lowercase-name',
            error: 'Disallowed secret environment variable name: "invalid-lowercase-name"'
          }
        ])
      } finally {
        rmSync(repoDir, { recursive: true, force: true })
      }
    } finally {
      warnSpy.mockRestore()
    }
  })
})
