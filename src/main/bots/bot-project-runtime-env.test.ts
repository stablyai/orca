import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
  const disabled = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
  const bot = { id: 'bot-1' }
  let root: string
  let launch: { cwd: string; configDir: string }

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'orca-bot-memory-')))
    launch = { cwd: join(root, 'bots', 'bot-1'), configDir: join(root, 'claude') }
    await mkdir(join(launch.cwd, '.claude'), { recursive: true })
    await mkdir(launch.configDir)
    vi.stubEnv('CLAUDE_CODE_MANAGED_SETTINGS_PATH', join(root, 'managed'))
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })

  it('disables Claude Code auto-memory only for Claude bot sessions', async () => {
    const store = makeStore()
    await expect(resolveBotSessionEnv(bot, store, 'claude', launch)).resolves.toEqual(disabled)
    await expect(resolveBotSessionEnv(bot, store, 'codex', launch)).resolves.toEqual({})
    await expect(resolveBotSessionEnv(null, store, 'claude', launch)).resolves.toEqual({})
  })

  it('lets project envVars override the default, without case on Windows', async () => {
    const store = makeStore()
    const bound = { id: 'bot-1', projectId: 'proj_bot' }
    await expect(resolveBotSessionEnv(bound, store, 'claude', launch)).resolves.toEqual({
      ...disabled,
      APP_ENV: 'staging'
    })

    const envVars = { claude_code_disable_auto_memory: '0' }
    const overriding: ProjectRuntimeContextStore = {
      ...store,
      getProjects: () => [{ ...sampleProject, config: { ...sampleProject.config, envVars } }]
    }
    await expect(
      resolveBotSessionEnv(bound, overriding, 'claude', launch, 'win32')
    ).resolves.toEqual(envVars)
  })

  it("leaves Claude's memory on when its settings choose it", async () => {
    const userSettings = join(launch.configDir, 'settings.json')
    const localSettings = join(launch.cwd, '.claude', 'settings.local.json')
    const envFor = async (file: string, settings: string) => {
      await writeFile(file, settings)
      const env = await resolveBotSessionEnv(bot, undefined, 'claude', launch)
      await rm(file)
      return env
    }
    await expect(envFor(userSettings, '{"autoMemoryDirectory":"~/vault"}')).resolves.toEqual({})
    await expect(envFor(localSettings, '{"autoMemoryEnabled":true}')).resolves.toEqual({})
    await expect(envFor(userSettings, '{"autoMemoryEnabled":false}')).resolves.toEqual(disabled)
    await expect(envFor(userSettings, 'not json')).resolves.toEqual(disabled)
  })

  it('keeps notes a bot or its subagent already saved in Claude memory readable', async () => {
    const bucket = launch.cwd.replace(/[^a-zA-Z0-9]/g, '-')
    for (const memory of [
      join(launch.configDir, 'projects', bucket, 'memory'),
      join(launch.configDir, 'agent-memory', 'reviewer'),
      join(launch.cwd, '.claude', 'agent-memory-local', 'reviewer')
    ]) {
      // Claude makes the empty folder itself, so only a note counts.
      await mkdir(memory, { recursive: true })
      const env = () => resolveBotSessionEnv(bot, undefined, 'claude', launch)
      await expect(env()).resolves.toEqual(disabled)
      const note = join(memory, 'MEMORY.md')
      await writeFile(note, '- likes tea')
      await expect(env()).resolves.toEqual({})
      await rm(note)
    }
  })
})
