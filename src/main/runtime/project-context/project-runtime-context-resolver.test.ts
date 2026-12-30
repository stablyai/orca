import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { mergeGitConfigEnvProtocol } from '#shared/git/commands/git-credential-prompt-env'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import {
  mergeSecretDeclarations
} from '../../credentials/project-secrets/project-runtime-secret-env'
import { ProjectSecretResolver } from '../../credentials/project-secrets/project-secret-resolver'
import {
  mergeProjectEnvDefaults,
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
      const slowLookup = (project: Project, slow = 'DATABASE_URL') =>
        resolveProjectRuntimeContext({
          store: { ...store, getProjects: () => [project] },
          repoId: 'repo-api',
          principal: { kind: 'chat' },
          timeoutMs: 15,
          resolveSecrets: (args) =>
            args.declarations.some((decl) => decl.name === slow)
              ? new Promise(() => undefined)
              : resolveSecrets(args)
        })
      const required = slowLookup(sampleProject)
      const optional = slowLookup({
        ...sampleProject,
        config: {
          ...sampleProject.config,
          secretDeclarations: [
            { name: 'NPM_TOKEN', required: true, stage: 'build' },
            { name: 'DATABASE_URL', required: false, stage: 'runtime' }
          ]
        }
      })
      const mixed = slowLookup(
        {
          ...sampleProject,
          config: {
            secretDeclarations: [
              { name: 'DEPLOY_KEY', required: false },
              { name: 'DATABASE_URL', required: true }
            ]
          }
        },
        'DEPLOY_KEY'
      )
      await vi.advanceTimersByTimeAsync(20)
      expect(await mixed).toMatchObject({
        timedOut: true,
        timedOutRequired: false,
        env: { DATABASE_URL: 'val:db' }
      })
      expect((await required).timedOutRequired).toBe(true)
      expect(await optional).toMatchObject({
        timedOut: true,
        timedOutRequired: false,
        env: { APP_ENV: 'development' }
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('ignores an agent folder or certificate path of a Windows machine on POSIX only', async () => {
    const kept = {
      SSL_CERT_FILE: '///etc/ssl/ca.crt',
      CLAUDE_CONFIG_DIR: '//srv/claude',
      WINDOWS_OUT: 'C:\\out',
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local'
    }
    const windows = {
      CODEX_HOME: 'C:\\Users\\dev\\.codex',
      MIMOCODE_HOME: 'c:/Users/dev/.mimo',
      SSL_CERT_DIR: '\\\\nas\\certs'
    }
    const project = { ...sampleProject, config: { envVars: { ...kept, ...windows } } }
    const envOn = async (platform: NodeJS.Platform) => {
      const spy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
      try {
        const context = await resolveProjectRuntimeContext({
          store: { ...makeStore(), getProjects: () => [project] },
          projectId: project.id,
          principal: { kind: 'chat' }
        })
        return context.env
      } finally {
        spy.mockRestore()
      }
    }
    expect(await envOn('linux')).toEqual(kept)
    expect(await envOn('darwin')).toEqual(kept)
    expect(await envOn('win32')).toEqual({ ...kept, ...windows })
  })

  it('gives a Windows launch one value for names that differ only in case', async () => {
    const envVars = {
      TF_VAR_REGION: 'old',
      TF_VAR_region: 'new',
      npm_token: 'plain',
      App_Mode: 'project',
      database_url: 'project',
      http_proxy: 'blocked',
      Orca_User_Data_Path: 'blocked'
    }
    const project = { ...sampleProject, config: { ...sampleProject.config, envVars } }
    const launchOn = async (platform: NodeJS.Platform) => {
      const spy = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
      try {
        const context = await resolveProjectRuntimeContext({
          store: { ...makeStore(), getProjects: () => [project] },
          projectId: project.id,
          principal: { kind: 'user-terminal' },
          stage: 'build',
          resolveSecrets: makeSecretResolver()
        })
        const spawnOptions = { env: { APP_MODE: 'launch' } }
        const env = { APP_MODE: 'launch' }
        mergeProjectEnvDefaults(context.env, spawnOptions, env)
        expect(env).toEqual(spawnOptions.env)
        return mergeGitConfigEnvProtocol({ DATABASE_URL: 'machine' }, env)
      } finally {
        spy.mockRestore()
      }
    }
    const windows = {
      TF_VAR_region: 'new',
      NPM_TOKEN: 'val:npm',
      APP_MODE: 'launch',
      database_url: 'project'
    }
    expect(await launchOn('win32')).toEqual(windows)
    expect(await launchOn('linux')).toEqual({
      ...windows,
      DATABASE_URL: 'machine',
      TF_VAR_REGION: 'old',
      npm_token: 'plain',
      App_Mode: 'project'
    })
  })

  it('treats omitted required flags in project and orca.yaml secrets as required', async () => {
    expect(mergeSecretDeclarations([{ name: 'DEPLOY_KEY' }], undefined)).toEqual([
      { name: 'DEPLOY_KEY', required: true }
    ])
    expect(
      mergeSecretDeclarations([{ name: 'DEPLOY_KEY', required: false }], [{ name: 'DEPLOY_KEY' }])
    ).toEqual([{ name: 'DEPLOY_KEY', required: true }])
    expect(
      mergeSecretDeclarations([{ name: 'DEPLOY_KEY' }], [{ name: 'DEPLOY_KEY', required: false }])
    ).toEqual([{ name: 'DEPLOY_KEY', required: true }])
    expect(
      mergeSecretDeclarations(
        [{ name: 'DEPLOY_KEY', required: false }],
        [{ name: 'DEPLOY_KEY', required: false }]
      )
    ).toEqual([{ name: 'DEPLOY_KEY', required: false }])
    expect(mergeSecretDeclarations([{ name: 'DEPLOY_KEY', required: false }], undefined)).toEqual([
      { name: 'DEPLOY_KEY', required: false }
    ])

    const projectWithOmittedRequired: Project = {
      ...sampleProject,
      config: {
        secretDeclarations: [{ name: 'DEPLOY_KEY' }]
      }
    }
    const chatCtx = await resolveProjectRuntimeContext({
      store: { ...makeStore(), getProjects: () => [projectWithOmittedRequired] },
      projectId: sampleProject.id,
      principal: { kind: 'chat' },
      resolveSecrets: makeSecretResolver()
    })
    expect(chatCtx.missingRequiredSecrets).toEqual(['DEPLOY_KEY'])

    const repoDir = mkdtempSync(join(tmpdir(), 'orca-secret-merge-'))
    try {
      writeFileSync(join(repoDir, 'orca.yaml'), 'secrets:\n  - DEPLOY_KEY\n', 'utf8')
      const projectDowngradingYaml: Project = {
        ...sampleProject,
        config: {
          secretDeclarations: [{ name: 'DEPLOY_KEY', required: false }]
        }
      }
      const terminalCtx = await resolveProjectRuntimeContext({
        store: {
          ...makeStore(),
          getRepo: (repoId) =>
            repoId === 'repo-api'
              ? {
                  id: 'repo-api',
                  path: repoDir,
                  displayName: 'api',
                  badgeColor: '#3b82f6',
                  addedAt: 1
                }
              : undefined,
          getProjects: () => [projectDowngradingYaml]
        },
        projectId: sampleProject.id,
        repoId: 'repo-api',
        principal: { kind: 'user-terminal' },
        resolveSecrets: makeSecretResolver()
      })
      expect(terminalCtx.missingRequiredSecrets).toEqual(['DEPLOY_KEY'])
    } finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })
})
