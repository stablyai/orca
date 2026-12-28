import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { resolveAgentSessionLaunchDirectory } from '../../runtime/agent-session/launch/agent-session-launch-directory'
import { makeTestBot } from '../core/bot.test-fixture'
import { botStructuredSessionWiring } from '../chats/bot-structured-session-wiring'
import { createBotMemoryRecord } from '../soul-memory/bot-memory-record'
import { NO_BOT_CHAT_JOURNAL } from '../turns/bot-turn-rows'
import { BOT_MEMORY_SEED, botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { resolveProjectBotSessionCwd } from './bot-project-session-context'
import { resolveWorkspaceProjectSharedMemory } from './project-shared-memory'

let root: string
let botsRoot: string
let projectDir: string

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-bot-cwd-')))
  const userData = join(root, 'user-data')
  botsRoot = join(userData, 'bots')
  projectDir = join(root, 'sdk-manager')
  await mkdir(projectDir, { recursive: true })
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => root,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  initOrcaProfilePaths()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('Project Bot decoupled home vs CWD & shared project MEMORY.md', () => {
  it('injects read-only shared MEMORY.md into project worktree sessions without SOUL.md and skips missing/empty/remote', async () => {
    const projectBot = makeTestBot({
      id: 'bot-sdk',
      name: 'sdk-manager Bot',
      folder: 'sdk-manager-bot',
      projectId: 'proj-sdk',
      projectOwned: true
    })
    const homeDir = botHomeFolder(projectBot, botsRoot)
    await mkdir(homeDir, { recursive: true })
    await writeFile(join(homeDir, 'SOUL.md'), 'SECRET COORDINATOR SOUL RULE: Always delegate code!')
    await writeFile(
      join(homeDir, 'MEMORY.md'),
      '# Memory\n\n- 2026-12-28 Build command is `pnpm build:sdk`\n'
    )

    const store = {
      getBots: () => [projectBot],
      getRepo: (id: string) =>
        id === 'repo-sdk'
          ? {
              id: 'repo-sdk',
              path: projectDir,
              displayName: 'sdk-manager',
              badgeColor: '',
              addedAt: 0
            }
          : id === 'repo-remote'
            ? {
                id: 'repo-remote',
                path: '/srv/sdk-manager',
                displayName: 'sdk-manager',
                badgeColor: '',
                addedAt: 0,
                connectionId: 'ssh-1'
              }
            : undefined,
      getProjects: () => [
        {
          id: 'proj-sdk',
          displayName: 'sdk-manager',
          badgeColor: '',
          sourceRepoIds: ['repo-sdk', 'repo-remote'],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      getProjectHostSetups: () => [],
      getFolderWorkspace: (id: string) =>
        id === 'fw-task'
          ? {
              id: 'fw-task',
              name: 'Task folder',
              folderPath: join(root, 'task-folder'),
              projectId: 'proj-sdk',
              addedAt: 0
            }
          : undefined
    }

    // Git worktree belonging to Project receives read-only MEMORY.md + 3-line handoff bridge, never SOUL.md.
    const wtMemory = await resolveWorkspaceProjectSharedMemory({
      workspaceId: `repo-sdk::${join(root, 'wt-feature')}`,
      executionHostId: 'local',
      store,
      botsRoot
    })
    expect(wtMemory).not.toBeNull()
    expect(wtMemory).toContain('Shared Project Memory (Read-Only)')
    expect(wtMemory).toContain('Build command is `pnpm build:sdk`')
    expect(wtMemory).toContain('Do NOT edit or write directly to MEMORY.md')
    expect(wtMemory).toContain('## Project Bot Coordination')
    expect(wtMemory).toContain('You belong to Project Bot sdk-manager Bot.')
    expect(wtMemory).toContain(
      "orca orchestration send --to \"bot:sdk-manager Bot\" --type handoff --subject '<title>' --body '...'"
    )
    expect(wtMemory).not.toContain('SECRET COORDINATOR SOUL RULE')

    // Non-bot folder workspace bound to Project also receives read-only MEMORY.md + handoff bridge.
    const folderMemory = await resolveWorkspaceProjectSharedMemory({
      workspaceId: folderWorkspaceKey('fw-task'),
      executionHostId: 'local',
      store,
      botsRoot
    })
    expect(folderMemory).toContain('Build command is `pnpm build:sdk`')
    expect(folderMemory).toContain('## Project Bot Coordination')

    // Bot's own home folder does not double-inject read-only shared memory.
    expect(
      await resolveWorkspaceProjectSharedMemory({
        workspaceId: folderWorkspaceKey(projectBot.folderWorkspaceId),
        executionHostId: 'local',
        store,
        botsRoot
      })
    ).toBeNull()

    // Remote execution host or SSH repo skips cleanly with zero error.
    expect(
      await resolveWorkspaceProjectSharedMemory({
        workspaceId: `repo-sdk::${join(root, 'wt-feature')}`,
        executionHostId: 'ssh:ssh-1',
        store,
        botsRoot
      })
    ).toBeNull()
    expect(
      await resolveWorkspaceProjectSharedMemory({
        workspaceId: 'repo-remote::/srv/wt-feature',
        executionHostId: 'local',
        store,
        botsRoot
      })
    ).toBeNull()

    // Multi-byte UTF-8 file larger than 25 KB truncates cleanly without replacement characters.
    const cjkLine = `- ${'这是一个跨字节边界测试记忆条目🚀'.repeat(40)}\n`
    await writeFile(join(homeDir, 'MEMORY.md'), cjkLine.repeat(40))
    const cappedDisk = await resolveWorkspaceProjectSharedMemory({
      workspaceId: `repo-sdk::${join(root, 'wt-feature')}`,
      executionHostId: 'local',
      store,
      botsRoot
    })
    expect(cappedDisk).not.toBeNull()
    expect(cappedDisk).toContain('truncated to 200 lines / 25 KB')
    expect(cappedDisk).not.toContain('\uFFFD')

    // Seed-only or missing MEMORY.md omits shared memory block but still emits the 3-line handoff bridge.
    await writeFile(join(homeDir, 'MEMORY.md'), BOT_MEMORY_SEED)
    const seedOnly = await resolveWorkspaceProjectSharedMemory({
      workspaceId: `repo-sdk::${join(root, 'wt-feature')}`,
      executionHostId: 'local',
      store,
      botsRoot
    })
    expect(seedOnly).not.toBeNull()
    expect(seedOnly).not.toContain('Shared Project Memory (Read-Only)')
    expect(seedOnly).toContain('## Project Bot Coordination')
    expect(seedOnly).toContain('You belong to Project Bot sdk-manager Bot.')
    expect(seedOnly).toContain(
      "orca orchestration send --to \"bot:sdk-manager Bot\" --type handoff --subject '<title>' --body '...'"
    )

    await rm(join(homeDir, 'MEMORY.md'))
    const missingMemory = await resolveWorkspaceProjectSharedMemory({
      workspaceId: `repo-sdk::${join(root, 'wt-feature')}`,
      executionHostId: 'local',
      store,
      botsRoot
    })
    expect(missingMemory).not.toBeNull()
    expect(missingMemory).not.toContain('Shared Project Memory (Read-Only)')
    expect(missingMemory).toContain('## Project Bot Coordination')

    // Plain bot name renders unquoted `bot:<name>` address; paused Project Bot omits active handoff bridge.
    const plainNameBot = makeTestBot({
      id: 'bot-orion',
      name: 'Orion',
      folder: 'orion',
      projectId: 'proj-sdk',
      projectOwned: true
    })
    const plainBridge = await resolveWorkspaceProjectSharedMemory({
      workspaceId: `repo-sdk::${join(root, 'wt-feature')}`,
      executionHostId: 'local',
      store: { ...store, getBots: () => [plainNameBot] },
      botsRoot
    })
    expect(plainBridge).toContain(
      "orca orchestration send --to bot:Orion --type handoff --subject '<title>' --body '...'"
    )

    const pausedBot = makeTestBot({
      ...plainNameBot,
      paused: true
    })
    expect(
      await resolveWorkspaceProjectSharedMemory({
        workspaceId: `repo-sdk::${join(root, 'wt-feature')}`,
        executionHostId: 'local',
        store: { ...store, getBots: () => [pausedBot] },
        botsRoot
      })
    ).toBeNull()
  })

  it('decouples Project Bot runtime CWD from botHomeFolder for existing pinned records and falls back when project dir is missing', async () => {
    const projectBot = makeTestBot({
      id: 'bot-sdk',
      name: 'sdk-manager Bot',
      folder: 'sdk-manager-bot',
      projectId: 'proj-sdk',
      projectOwned: true
    })
    const homeDir = botHomeFolder(projectBot)
    await mkdir(homeDir, { recursive: true })
    await writeFile(join(homeDir, 'SOUL.md'), 'Project bot soul in bot home')
    await writeFile(join(homeDir, 'MEMORY.md'), '- Remembered in bot home\n')

    const store = {
      getBots: () => [projectBot],
      getRepos: () => [
        {
          id: 'repo-sdk',
          path: projectDir,
          displayName: 'sdk-manager',
          badgeColor: '',
          addedAt: 0
        }
      ],
      getRepo: (id: string) =>
        id === 'repo-sdk'
          ? {
              id: 'repo-sdk',
              path: projectDir,
              displayName: 'sdk-manager',
              badgeColor: '',
              addedAt: 0
            }
          : undefined,
      getProjects: () => [
        {
          id: 'proj-sdk',
          displayName: 'sdk-manager',
          badgeColor: '',
          sourceRepoIds: ['repo-sdk'],
          createdAt: 0,
          updatedAt: 0
        }
      ],
      getProjectHostSetups: () => []
    }

    const wiring = botStructuredSessionWiring({
      store: () => store,
      bots: {
        endFirstRun: async () => {},
        memory: createBotMemoryRecord(localBotHomeFilesystem),
        setHome: async () => projectBot,
        homeCleared: async () => {}
      },
      chats: NO_BOT_CHAT_JOURNAL,
      work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
      lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
      turnReplied: () => {}
    })

    // Existing Project Bot session with old bot-home pin resolves immediately to bound Project checkout.
    const existingRecord = agentSessionRecordFixture()
    existingRecord.location.workspaceId = folderWorkspaceKey(projectBot.folderWorkspaceId)
    existingRecord.location.workspaceKind = 'folder'
    existingRecord.location.executionHostId = 'local'
    existingRecord.location.wslDistro = null
    existingRecord.launchDirectory = homeDir

    const resolvedCwd = await resolveAgentSessionLaunchDirectory(
      {
        store: { pinLaunchDirectory: vi.fn() },
        resolveWorkspacePath: async () => homeDir,
        resolveProjectBotLaunchDirectory: wiring.resolveProjectBotLaunchDirectory
      },
      existingRecord
    )
    expect(resolvedCwd).toBe(projectDir)

    // Preamble reads SOUL.md and MEMORY.md from botHomeFolder (not projectDir) and explains both paths.
    const instructions = await wiring.resolveSessionInstructions(
      existingRecord,
      resolvedCwd,
      null,
      false
    )
    expect(instructions).toContain('Project bot soul in bot home')
    expect(instructions).toContain('Remembered in bot home')
    expect(instructions).toContain(projectDir)
    expect(instructions).toContain(homeDir)

    // Missing project checkout path falls back gracefully to botHomeFolder.
    await rm(projectDir, { recursive: true, force: true })
    expect(await resolveProjectBotSessionCwd(projectBot, store)).toBeNull()
    const fallbackCwd = await resolveAgentSessionLaunchDirectory(
      {
        store: { pinLaunchDirectory: vi.fn() },
        resolveWorkspacePath: async () => homeDir,
        resolveProjectBotLaunchDirectory: wiring.resolveProjectBotLaunchDirectory
      },
      existingRecord
    )
    expect(fallbackCwd).toBe(homeDir)
  })
})
