import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { DEVIN_LAUNCH_SPEC } from './devin-acp-launch-spec'
import { loadDevinSkillRoots } from '../acp/launch/acp-skill-roots'
import { createNativeChatVisualsDelivery } from '../native-chat/conversation-files/native-chat-visuals-delivery'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import {
  createAcpStructuredLaunchResolver,
  TEST_SPAWN_TOKEN
} from '../runtime/agent-session/launch/structured-agent-launch-composition.test-support'

const DEVIN_ACCOUNT_VAR = process.platform === 'win32' ? 'APPDATA' : 'XDG_DATA_HOME'

describe('Devin inline visuals launch delivery', () => {
  const roots: string[] = []

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  async function makeFixture() {
    const root = await mkdtemp(join(tmpdir(), 'orca-devin-visuals-'))
    roots.push(root)
    const dataDirectory = join(root, 'user-data')
    const cwd = join(root, 'workspace')
    const accountPath = join(root, 'devin-home')
    const pluginDir = join(root, 'native-chat-visuals')
    const skillDir = join(pluginDir, 'skills', 'orca-chat-visuals')
    await Promise.all([
      mkdir(dataDirectory, { recursive: true }),
      mkdir(cwd, { recursive: true }),
      mkdir(accountPath, { recursive: true }),
      mkdir(skillDir, { recursive: true })
    ])
    const skillText =
      '---\nname: orca-chat-visuals\ndescription: Inline visuals\nuser-invocable: false\n---\n# Visuals\n'
    await writeFile(join(skillDir, 'SKILL.md'), skillText)
    return {
      root,
      dataDirectory,
      cwd,
      accountPath,
      skillLocation: { pluginDir, skillsRoot: join(pluginDir, 'skills') },
      skillText
    }
  }

  function resolverFor(
    fx: Awaited<ReturnType<typeof makeFixture>>,
    sessionId: string,
    overrides: Partial<Parameters<typeof createAcpStructuredLaunchResolver>[1]> = {}
  ) {
    const record = agentSessionRecordFixture({
      sessionId,
      provider: 'devin',
      accountHome: { variable: DEVIN_ACCOUNT_VAR, path: fx.accountPath },
      location: { workspaceId: 'ws-devin' }
    })
    return createAcpStructuredLaunchResolver(DEVIN_LAUNCH_SPEC, {
      store: {
        getRecord: (id) => (id === record.sessionId ? record : null),
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => fx.cwd,
      resolveEnvironment: async () => ({ HOME: fx.root, PATH: '/usr/bin:/bin' }),
      prepareVisuals: createNativeChatVisualsDelivery({
        stateDirectory: fx.dataDirectory,
        resolveSkill: async () => fx.skillLocation,
        logger: { warn() {}, error() {} }
      }),
      savedSession: { hasProviderTurn: async () => false, hasRecordedItem: async () => false },
      resolveCommand: () => '/usr/local/bin/devin',
      inheritedEnv: {},
      probeVersion: async () => ({ version: '3000.14.30821' }),
      dataDirectory: fx.dataDirectory,
      ...overrides
    })
  }

  const identityFor = (sessionId: string) => ({
    sessionId,
    workspaceId: 'ws-devin',
    hostId: LOCAL_EXECUTION_HOST_ID,
    agent: 'devin' as const,
    providerHandle: null
  })

  it('stages a regular-file copy without touching the workspace and unlinks without following link targets on release', async () => {
    const fx = await makeFixture()
    const resolve = resolverFor(fx, 'devin-plain')
    const launch = await resolve({
      identity: identityFor('devin-plain'),
      spawnToken: TEST_SPAWN_TOKEN,
      permissionMode: 'accept-edits'
    })

    expect(launch.visualsScratchFolder).toBeTruthy()
    expect(launch.env.ORCA_CHAT_SCRATCH_DIR).toBe(launch.visualsScratchFolder)
    expect(launch.additionalDirectories).toHaveLength(2)
    expect(launch.additionalDirectories?.[0]).toBe(launch.visualsScratchFolder)

    const stagedDir = launch.additionalDirectories![1]!
    const stagedSkill = join(stagedDir, '.devin', 'skills', 'orca-chat-visuals', 'SKILL.md')
    const stats = await lstat(stagedSkill)
    expect(stats.isFile()).toBe(true)
    expect(stats.isSymbolicLink()).toBe(false)
    expect(await readFile(stagedSkill, 'utf8')).toBe(fx.skillText)
    expect(await readdir(fx.cwd)).toEqual([])

    const outsideDir = join(fx.root, 'outside-target')
    await mkdir(outsideDir, { recursive: true })
    await writeFile(join(outsideDir, 'keep.txt'), 'preserve')
    await symlink(
      outsideDir,
      join(stagedDir, 'linked-outside'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    await launch.release?.()
    await expect(lstat(stagedDir)).rejects.toThrow()
    expect(await readFile(join(outsideDir, 'keep.txt'), 'utf8')).toBe('preserve')
  })

  it('skips linksOut project skill roots from staged dirs and keeps scratch paths out of AGENTS.local.md', async () => {
    const fx = await makeFixture()
    const linkedDir = join(fx.root, 'linked-skills')
    await mkdir(join(linkedDir, 'skills', 'project-skill'), { recursive: true })
    await writeFile(join(linkedDir, 'skills', 'project-skill', 'SKILL.md'), '# Project skill\n')

    const resolve = resolverFor(fx, 'devin-bot', {
      resolveLinkedSkills: async () => ({
        root: { pluginDir: linkedDir, skillsRoot: join(linkedDir, 'skills'), linksOut: true },
        projects: [
          {
            name: 'AppRepo',
            repoPath: join(fx.root, 'app-repo'),
            skills: [
              {
                name: 'project-skill',
                description: 'Project skill',
                skillFile: join(
                  fx.root,
                  'app-repo',
                  '.agents',
                  'skills',
                  'project-skill',
                  'SKILL.md'
                )
              }
            ]
          }
        ]
      }),
      resolveInstructions: async (_record, _cwd, linkedSection) =>
        ['You are OpsBot.', linkedSection].filter(Boolean).join('\n\n')
    })

    const launch = await resolve({
      identity: identityFor('devin-bot'),
      spawnToken: TEST_SPAWN_TOKEN,
      permissionMode: 'full-access'
    })

    try {
      const stagedDir = launch.additionalDirectories![1]!
      expect(await readdir(join(stagedDir, '.devin', 'skills'))).toEqual(['orca-chat-visuals'])
      const agentsLocal = await readFile(join(fx.cwd, 'AGENTS.local.md'), 'utf8')
      expect(agentsLocal).toContain('You are OpsBot.')
      expect(agentsLocal).toContain('project-skill')
      expect(agentsLocal).not.toContain(launch.visualsScratchFolder!)
      expect(agentsLocal).not.toContain('## Inline visuals')
    } finally {
      await launch.release?.()
    }
  })

  it('skips staging at rest, degrades cleanly when the skill file is missing, and releases on mid-launch failure', async () => {
    const fx = await makeFixture()
    expect(
      await loadDevinSkillRoots({ roots: [fx.skillLocation], version: '3000.17.20', env: {} })
    ).toBeNull()

    const emptyRoot = join(fx.root, 'empty-skill-root')
    await mkdir(emptyRoot, { recursive: true })
    const missingLaunch = await resolverFor(fx, 'devin-missing', {
      prepareVisuals: createNativeChatVisualsDelivery({
        stateDirectory: fx.dataDirectory,
        resolveSkill: async () => ({ pluginDir: emptyRoot, skillsRoot: emptyRoot }),
        logger: { warn() {}, error() {} }
      })
    })({
      identity: identityFor('devin-missing'),
      spawnToken: TEST_SPAWN_TOKEN,
      permissionMode: 'accept-edits'
    })
    expect(missingLaunch.env.ORCA_CHAT_SCRATCH_DIR).toBeUndefined()
    expect(missingLaunch.additionalDirectories).toBeUndefined()

    await expect(
      resolverFor(fx, 'devin-fail-mid', {
        resolveInstructions: async () => {
          throw new Error('instructions failed')
        }
      })({
        identity: identityFor('devin-fail-mid'),
        spawnToken: TEST_SPAWN_TOKEN,
        permissionMode: 'accept-edits'
      })
    ).rejects.toThrow('instructions failed')

    let vanished = false
    const vanishedRecord = agentSessionRecordFixture({
      sessionId: 'devin-fail-post-part',
      provider: 'devin',
      accountHome: { variable: DEVIN_ACCOUNT_VAR, path: fx.accountPath },
      location: { workspaceId: 'ws-devin' }
    })
    await expect(
      resolverFor(fx, 'devin-fail-post-part', {
        store: {
          getRecord: (id) => (!vanished && id === vanishedRecord.sessionId ? vanishedRecord : null),
          pinLaunchDirectory: async () => vanishedRecord
        },
        resolveInstructions: async () => {
          vanished = true
          return null
        }
      })({
        identity: identityFor('devin-fail-post-part'),
        spawnToken: TEST_SPAWN_TOKEN,
        permissionMode: 'accept-edits'
      })
    ).rejects.toThrow()

    const remaining = await readdir(join(fx.dataDirectory, 'acp-instructions-folders')).catch(
      () => []
    )
    expect(remaining).toEqual([])
    expect(await readdir(fx.cwd)).toEqual([])
  })
})
