import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { resolveAgentSessionLaunchDirectory } from '../../runtime/agent-session/launch/agent-session-launch-directory'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { structuredWorkerProcessIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { makeTestBot } from '../core/bot.test-fixture'
import { BotController } from '../core/bot-controller'
import { botOfSession, runsForBot } from '../chats/bot-session-tabs'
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
  projectDir = join(root, 'acme-app')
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

describe('Project Bot unified worktree sub-sessions, provenance & worker shared memory', () => {
  it('injects concise read-only shared MEMORY.md for dispatched workers without SOUL.md or Plan B handoff bridge', async () => {
    const projectBot = makeTestBot({
      id: 'bot-acme',
      name: 'Acme Bot',
      folder: 'acme-bot',
      projectId: 'proj-acme',
      projectOwned: true
    })
    const homeDir = botHomeFolder(projectBot, botsRoot)
    await mkdir(homeDir, { recursive: true })
    await writeFile(join(homeDir, 'SOUL.md'), 'SECRET COORDINATOR SOUL RULE: Always delegate code!')
    await writeFile(
      join(homeDir, 'MEMORY.md'),
      '# Memory\n\n- 2026-12-28 Build command is `pnpm build:app`\n'
    )

    const store = {
      getBots: () => [projectBot],
      getRepo: (id: string) =>
        id === 'repo-acme'
          ? {
              id: 'repo-acme',
              path: projectDir,
              displayName: 'acme-app',
              badgeColor: '',
              addedAt: 0
            }
          : id === 'repo-remote'
            ? {
                id: 'repo-remote',
                path: '/srv/acme-app',
                displayName: 'acme-app',
                badgeColor: '',
                addedAt: 0,
                connectionId: 'ssh-1'
              }
            : undefined,
      getProjects: () => [
        {
          id: 'proj-acme',
          displayName: 'acme-app',
          badgeColor: '',
          sourceRepoIds: ['repo-acme', 'repo-remote'],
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
              projectId: 'proj-acme',
              addedAt: 0
            }
          : undefined
    }

    // Dispatched worker in a Project git worktree gets concise read-only MEMORY.md (never SOUL.md or Plan B bridge).
    const wtMemory = await resolveWorkspaceProjectSharedMemory({
      workspaceId: `repo-acme::${join(root, 'wt-feature')}`,
      executionHostId: 'local',
      store,
      botsRoot
    })
    expect(wtMemory).not.toBeNull()
    expect(wtMemory).toContain('Shared Project Memory (Read-Only)')
    expect(wtMemory).toContain('Build command is `pnpm build:app`')
    expect(wtMemory).toContain('Do NOT edit or write directly to MEMORY.md')
    expect(wtMemory).not.toContain('## Project Bot Coordination')
    expect(wtMemory).not.toContain('SECRET COORDINATOR SOUL RULE')

    // Non-bot folder workspace bound to Project also receives concise read-only MEMORY.md.
    const folderMemory = await resolveWorkspaceProjectSharedMemory({
      workspaceId: folderWorkspaceKey('fw-task'),
      executionHostId: 'local',
      store,
      botsRoot
    })
    expect(folderMemory).toContain('Build command is `pnpm build:app`')
    expect(folderMemory).not.toContain('## Project Bot Coordination')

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
        workspaceId: `repo-acme::${join(root, 'wt-feature')}`,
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
      workspaceId: `repo-acme::${join(root, 'wt-feature')}`,
      executionHostId: 'local',
      store,
      botsRoot
    })
    expect(cappedDisk).not.toBeNull()
    expect(cappedDisk).toContain('truncated to 200 lines / 25 KB')
    expect(cappedDisk).not.toContain('\uFFFD')

    // Seed-only or missing MEMORY.md returns null cleanly.
    await writeFile(join(homeDir, 'MEMORY.md'), BOT_MEMORY_SEED)
    expect(
      await resolveWorkspaceProjectSharedMemory({
        workspaceId: `repo-acme::${join(root, 'wt-feature')}`,
        executionHostId: 'local',
        store,
        botsRoot
      })
    ).toBeNull()

    await rm(join(homeDir, 'MEMORY.md'))
    expect(
      await resolveWorkspaceProjectSharedMemory({
        workspaceId: `repo-acme::${join(root, 'wt-feature')}`,
        executionHostId: 'local',
        store,
        botsRoot
      })
    ).toBeNull()
  })

  it('runs owner direct chats in any Project worktree as first-class Project Bot sub-sessions while keeping dispatched workers worker-scoped', async () => {
    const projectBot = makeTestBot({
      id: 'bot-acme',
      name: 'Acme Bot',
      folder: 'acme-bot',
      projectId: 'proj-acme',
      projectOwned: true
    })
    const homeDir = botHomeFolder(projectBot)
    const featureDir = join(root, 'wt-feature')
    await mkdir(homeDir, { recursive: true })
    await mkdir(featureDir, { recursive: true })
    await writeFile(join(homeDir, 'SOUL.md'), 'Acme Project Bot Soul: own the release pipeline.')
    await writeFile(join(homeDir, 'MEMORY.md'), '# Memory\n\n- 2026-12-28 Deploy on Tuesdays\n')

    const worktreeId = `repo-acme::${featureDir}`
    const db = new OrchestrationDb(':memory:')
    const ownerSessionId = '11111111-1111-4111-8111-111111111111'
    const workerSessionId = '22222222-2222-4222-8222-222222222222'
    const homeSessionId = '33333333-3333-4333-8333-333333333333'

    try {
      // Mark only workerSessionId as a dispatched structured worker in this worktree (session-level provenance).
      const run = db.runs.createRun({
        objective: 'Implement feature',
        coordinatorHandle: `orca_session_id:${homeSessionId}`,
        coordinatorPaneKey: `chat:${homeSessionId}`
      })
      const task = db.tasks.createTask({ spec: 'Implement feature', runId: run.id })
      db.db
        .prepare(
          `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_orca_session_id, process_incarnation, status)
           VALUES (?, ?, ?, ?, ?, 'dispatched')`
        )
        .run(
          'ctx_worker_1',
          run.id,
          task.id,
          workerSessionId,
          structuredWorkerProcessIncarnation(workerSessionId)
        )
      db.db
        .prepare('INSERT INTO worker_dispatches (dispatch_id, worktree_id, state) VALUES (?, ?, ?)')
        .run('ctx_worker_1', worktreeId, 'ready')

      const store = {
        getSettings: () => ({ botsEnabled: true }),
        getBots: () => [projectBot],
        getRepos: () => [
          {
            id: 'repo-acme',
            path: projectDir,
            displayName: 'acme-app',
            badgeColor: '',
            addedAt: 0
          }
        ],
        getRepo: (id: string) =>
          id === 'repo-acme'
            ? {
                id: 'repo-acme',
                path: projectDir,
                displayName: 'acme-app',
                badgeColor: '',
                addedAt: 0
              }
            : undefined,
        getProjects: () => [
          {
            id: 'proj-acme',
            displayName: 'acme-app',
            badgeColor: '',
            sourceRepoIds: ['repo-acme'],
            createdAt: 0,
            updatedAt: 0
          }
        ],
        getProjectHostSetups: () => [],
        getFolderWorkspace: () => undefined,
        // Simulate worktree originally created by a worker (worktree-level botOwner stamped!).
        peekWorktreeMetaForHost: () => ({
          botOwner: { botId: projectBot.id, how: 'worker' as const }
        })
      }

      const memory = createBotMemoryRecord(localBotHomeFilesystem)
      const wiring = botStructuredSessionWiring({
        store: () => store,
        bots: {
          endFirstRun: async () => {},
          memory,
          setHome: async () => projectBot,
          homeCleared: async () => {}
        },
        chats: NO_BOT_CHAT_JOURNAL,
        work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
        lookAround: {
          botOfLook: () => null,
          botOfTidyUp: () => null,
          lookTurnIsQuiet: () => false
        },
        turnReplied: () => {},
        orchestrationDb: () => db
      })

      const ownerRecord = agentSessionRecordFixture()
      ownerRecord.sessionId = ownerSessionId
      ownerRecord.location.workspaceId = worktreeId
      ownerRecord.location.workspaceKind = 'git-worktree'
      ownerRecord.location.executionHostId = 'local'
      ownerRecord.location.wslDistro = null

      const workerRecord = agentSessionRecordFixture()
      workerRecord.sessionId = workerSessionId
      workerRecord.location.workspaceId = worktreeId
      workerRecord.location.workspaceKind = 'git-worktree'
      workerRecord.location.executionHostId = 'local'
      workerRecord.location.wslDistro = null

      const homeRecord = agentSessionRecordFixture()
      homeRecord.sessionId = homeSessionId
      homeRecord.location.workspaceId = folderWorkspaceKey(projectBot.folderWorkspaceId)
      homeRecord.location.workspaceKind = 'folder'
      homeRecord.location.executionHostId = 'local'
      homeRecord.location.wslDistro = null

      // (a) Owner chat in worker-created Project worktree keeps worktree CWD (NOT botHomeFolder or main).
      const ownerCwd = await resolveAgentSessionLaunchDirectory(
        {
          store: { pinLaunchDirectory: vi.fn() },
          resolveWorkspacePath: async () => featureDir,
          resolveProjectBotLaunchDirectory: wiring.resolveProjectBotLaunchDirectory
        },
        ownerRecord
      )
      expect(ownerCwd).toBe(featureDir)
      expect(wiring.isBotHome(worktreeId)).toBe(false)
      expect(wiring.isProjectBotSession(ownerRecord)).toBe(true)

      // Owner worktree sub-session gets full Project Bot preamble (SOUL.md, MEMORY.md, rules, multi-thread coordination).
      const ownerInstructions = await wiring.resolveSessionInstructions(
        ownerRecord,
        ownerCwd,
        null,
        false
      )
      expect(ownerInstructions).toContain('Acme Project Bot Soul: own the release pipeline.')
      expect(ownerInstructions).toContain('Deploy on Tuesdays')
      expect(ownerInstructions).toContain('Project Bot worktree sub-session')
      expect(ownerInstructions).toContain('## Project Bot Multi-Thread Coordination')
      expect(ownerInstructions).toContain(featureDir)
      expect(ownerInstructions).toContain(homeDir)
      expect(ownerInstructions).not.toContain('Shared Project Memory (Read-Only)')

      // (b) Dispatched worker in the SAME worktree stays strictly worker-scoped (no SOUL.md, no coordinator rules).
      expect(wiring.isProjectBotSession(workerRecord)).toBe(false)
      const workerInstructions = await wiring.resolveSessionInstructions(
        workerRecord,
        featureDir,
        null,
        false
      )
      expect(workerInstructions).toContain('Shared Project Memory (Read-Only)')
      expect(workerInstructions).toContain('Deploy on Tuesdays')
      expect(workerInstructions).not.toContain('Acme Project Bot Soul')
      expect(workerInstructions).not.toContain('## Project Bot Multi-Thread Coordination')

      // Session-level provenance via BotController + botOfSession: owner chat resolves to Project Bot, worker returns null.
      const controller = new BotController({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies every store member BotController.projectBotForSession reads.
        getStore: () => store as unknown as RuntimeStore,
        notifyBotsWritten: () => {},
        createFolderWorkspace: async () => {
          throw new Error('unused')
        },
        deleteFolderWorkspace: async () => {},
        deleteBotAutomations: async () => {},
        botsRoot: () => botsRoot,
        slackIconsRoot: () => join(root, 'icons'),
        shareRolesFile: () => join(botsRoot, 'bot-share-roles.json'),
        filesystem: localBotHomeFilesystem,
        getOrchestrationDb: () => db
      })
      const fakeHost = {
        deps: {
          store: {
            getConversation: (id: string) =>
              id === ownerSessionId
                ? ownerRecord
                : id === workerSessionId
                  ? workerRecord
                  : id === homeSessionId
                    ? homeRecord
                    : null
          }
        }
      }
      expect(botOfSession(controller, ownerSessionId, fakeHost)?.id).toBe(projectBot.id)
      expect(botOfSession(controller, homeSessionId, fakeHost)?.id).toBe(projectBot.id)
      expect(botOfSession(controller, workerSessionId, fakeHost)).toBeNull()
      // Closing a worktree tab must close normally (runsForBot stays true only for bot home workspace).
      expect(runsForBot(controller, ownerSessionId, fakeHost)).toBe(false)
      expect(runsForBot(controller, homeSessionId, fakeHost)).toBe(true)

      // (d) Concurrent MEMORY.md updates across Home Chat and worktree sub-session preserve both facts without loss.
      const fixedNow = 1_800_000_000_000
      await wiring.resolveSessionInstructions(homeRecord, projectDir, null, false)
      const userMessage = {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'Update memory' }]
      }
      // Both sibling sessions start turns concurrently.
      await wiring.turnContext.plan(homeSessionId, userMessage, undefined, 'msg-home-1')
      await wiring.turnContext.plan(ownerSessionId, userMessage, undefined, 'msg-wt-1')

      // Home Chat adds Fact A and ends first.
      const memoryPath = join(homeDir, 'MEMORY.md')
      await writeFile(
        memoryPath,
        '# Memory\n\n- 2026-12-28 Deploy on Tuesdays\n- 2026-12-29 Fact A from Home\n'
      )
      const editRow = {
        sequence: 2,
        itemId: 'item-edit',
        revision: 1,
        observedAt: fixedNow,
        body: {
          kind: 'tool-call' as const,
          callId: 'c1',
          name: 'Edit',
          state: 'completed' as const,
          input: { file_path: memoryPath, old_string: 'Tuesdays', new_string: 'Tuesdays' }
        }
      }
      wiring.turnContext.turnEnded?.(homeSessionId, 'turn-1', async () => ({
        items: [editRow],
        openerIds: new Map(),
        cursor: { epoch: '1', sequence: 2 }
      }))
      // Home Chat's turn-end commits Fact A into the serialized BotMemoryRecord.
      await memory.after(projectBot.id, async () => undefined)

      // Worktree sub-session (which started before Fact A) writes from a stale copy, adding Fact B and dropping Fact A.
      await writeFile(
        memoryPath,
        '# Memory\n\n- 2026-12-28 Deploy on Tuesdays\n- 2026-12-29 Fact B from Worktree\n'
      )
      wiring.turnContext.turnEnded?.(ownerSessionId, 'turn-1', async () => ({
        items: [editRow],
        openerIds: new Map(),
        cursor: { epoch: '1', sequence: 2 }
      }))
      await memory.after(projectBot.id, async () => undefined)

      // Next turn on Home Chat sees Fact B while Fact A was restored by turn-end merge protection!
      const homeNextPlan = await wiring.turnContext.plan(
        homeSessionId,
        userMessage,
        undefined,
        'msg-home-2'
      )
      const finalDisk = await localBotHomeFilesystem.readText(memoryPath)
      expect(finalDisk).toContain('Fact A from Home')
      expect(finalDisk).toContain('Fact B from Worktree')
      expect(homeNextPlan?.text).toContain('Fact B from Worktree')
    } finally {
      db.close()
    }
  })

  it('decouples Project Bot runtime CWD from botHomeFolder for existing pinned records and falls back when project dir is missing', async () => {
    const projectBot = makeTestBot({
      id: 'bot-acme',
      name: 'Acme Bot',
      folder: 'acme-bot',
      projectId: 'proj-acme',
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
          id: 'repo-acme',
          path: projectDir,
          displayName: 'acme-app',
          badgeColor: '',
          addedAt: 0
        }
      ],
      getRepo: (id: string) =>
        id === 'repo-acme'
          ? {
              id: 'repo-acme',
              path: projectDir,
              displayName: 'acme-app',
              badgeColor: '',
              addedAt: 0
            }
          : undefined,
      getProjects: () => [
        {
          id: 'proj-acme',
          displayName: 'acme-app',
          badgeColor: '',
          sourceRepoIds: ['repo-acme'],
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
