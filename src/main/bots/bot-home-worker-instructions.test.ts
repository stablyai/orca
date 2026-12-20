import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { initDataPath } from '../persistence/loading-store/user-data-path'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { createBotMemoryRecord } from './bot-memory-record'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { makeTestBot } from './bot.test-fixture'
import type { Project } from '../../shared/project/project-types'

const HOME_CHAT_ID = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
const LIVE_WORKER_ID = testOrcaSessionId('00000000-0000-4000-8000-000000000003')
const LOST_WORKER_ID = testOrcaSessionId('00000000-0000-4000-8000-000000000004')

const NO_BG_RUNS = { botOfLook: () => null, botOfTidyUp: () => null }
const NOOP = () => {}

function makeRecord(sessionId: string, workspaceId: string, updatedAt = 1_000): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only fields read by bot wiring and chat listing.
  return {
    sessionId,
    provider: 'antigravity',
    location: { kind: 'local', executionHostId: 'local', workspaceId, wslDistro: null },
    ownerObservation: { claimStatus: 'owned' },
    providerHandleChain: [],
    instructionsKey: null,
    updatedAt,
    lastTurn: { at: updatedAt, prompt: 'do work', reply: 'done' }
  } as unknown as AgentSessionRecord
}

describe('structured workers started in a Bot home', () => {
  let root: string
  let previousEnv: AppEnvironment
  const registeredHandles: string[] = []

  beforeEach(async () => {
    previousEnv = getAppEnvironment()
    root = await mkdtemp(join(tmpdir(), 'orca-bot-home-worker-'))
    const userData = join(root, 'userData')
    await mkdir(userData, { recursive: true })
    setAppEnvironment({ ...previousEnv, getPath: () => userData, getAppPath: () => userData })
    initDataPath()
  })

  afterEach(async () => {
    while (registeredHandles.length > 0) {
      structuredWorkerIdentities.forget(registeredHandles.pop()!)
    }
    setAppEnvironment(previousEnv)
    initDataPath()
    await rm(root, { recursive: true, force: true })
  })

  it('strips coordinator rules and BotTurnContext from workers while keeping skills and Bound Project', async () => {
    const project: Project = {
      id: 'proj-1',
      displayName: 'Example Project',
      members: [],
      config: {}
    } as unknown as Project
    const bot = makeTestBot({
      id: 'bot-1',
      folder: 'bot-1',
      agent: 'antigravity',
      projectId: project.id,
      chatSessionId: HOME_CHAT_ID
    })
    const home = botHomeFolder(bot)
    await mkdir(join(home, 'skills/demo'), { recursive: true })
    await writeFile(join(home, 'SOUL.md'), '# Coordinator Soul\nUnique soul marker\n')
    await writeFile(join(home, 'MEMORY.md'), 'Unique memory marker\n')
    await writeFile(
      join(home, 'skills/demo/SKILL.md'),
      '---\nname: demo\ndescription: Demo skill\n---\n# Demo skill\n'
    )

    const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
    const workerHandle = mintStructuredWorkerHandle()
    registeredHandles.push(workerHandle)
    structuredWorkerIdentities.register({
      handle: workerHandle,
      sessionId: LIVE_WORKER_ID,
      agent: 'antigravity',
      paneKey: mintStructuredWorkerPaneKey(LIVE_WORKER_ID),
      processIncarnation: structuredWorkerProcessIncarnation(LIVE_WORKER_ID),
      worktreeId: workspaceId,
      hostScope: { kind: 'local', hostId: 'local' }
    })

    const wiring = botStructuredSessionWiring({
      store: () => ({
        getBots: () => [bot],
        getRepos: () => [],
        getProjects: () => [project],
        getSettings: () => ({})
      }),
      bots: {
        endFirstRun: async () => {},
        memory: createBotMemoryRecord(localBotHomeFilesystem),
        setHome: async () => bot
      },
      chats: NO_BOT_CHAT_JOURNAL,
      work: { turnNote: async () => 'Active work marker', handedOver: NOOP, turnEnded: NOOP },
      lookAround: { ...NO_BG_RUNS, lookTurnIsQuiet: () => false },
      recentChats: async () => ({ text: 'Recent chats marker', key: 'recent-1' }),
      turnReplied: NOOP,
      platform: process.platform
    })

    try {
      const linkedListing = '## Linked Project Skills\n- demo at /skills/demo/SKILL.md'
      const workerRecord = makeRecord(LIVE_WORKER_ID, workspaceId)
      const workerInstructions = await wiring.resolveSessionInstructions(
        workerRecord,
        home,
        linkedListing,
        false
      )
      expect(workerInstructions).not.toContain('Delegate code work to workers')
      expect(workerInstructions).not.toContain('Who you act as')
      expect(workerInstructions).not.toContain('Core rules')
      expect(workerInstructions).not.toContain('Unique soul marker')
      expect(workerInstructions).not.toContain('Unique memory marker')
      expect(workerInstructions).toContain(linkedListing)
      expect(workerInstructions).toContain('## Bound Project')
      expect(workerInstructions).toContain('Example Project')
      expect(await wiring.resolveSessionOwnSkills(workerRecord)).toEqual([
        await realpath(join(home, 'skills/demo'))
      ])

      const msg = {
        kind: 'message' as const,
        id: 'm1',
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'hello' }]
      }
      expect(wiring.turnContext.launchedInstructions?.(LIVE_WORKER_ID)).toBeNull()
      expect(await wiring.turnContext.launchUpdate?.(LIVE_WORKER_ID, msg, null)).toBeNull()
      expect(await wiring.turnContext.plan?.(LIVE_WORKER_ID, msg, null)).toBeNull()

      const homeRecord = makeRecord(HOME_CHAT_ID, workspaceId)
      const homeInstructions = await wiring.resolveSessionInstructions(
        homeRecord,
        home,
        linkedListing,
        false
      )
      expect(homeInstructions).toContain('Delegate code work to workers')
      expect(homeInstructions).toContain('Unique soul marker')
      expect(homeInstructions).toContain('Unique memory marker')

      // Also verify the DB-backed hook path (e.g., resumed worker after restart, not in memory).
      const restartedWiring = botStructuredSessionWiring({
        store: () => ({
          getBots: () => [bot],
          getRepos: () => [],
          getProjects: () => [project],
          getSettings: () => ({})
        }),
        bots: {
          endFirstRun: async () => {},
          memory: createBotMemoryRecord(localBotHomeFilesystem),
          setHome: async () => bot
        },
        chats: NO_BOT_CHAT_JOURNAL,
        work: { turnNote: async () => 'Active work marker', handedOver: NOOP, turnEnded: NOOP },
        lookAround: { ...NO_BG_RUNS, lookTurnIsQuiet: () => false },
        turnReplied: NOOP,
        platform: process.platform,
        isWorkerSession: (record) => record.sessionId === LOST_WORKER_ID
      })
      try {
        const lostInstructions = await restartedWiring.resolveSessionInstructions(
          makeRecord(LOST_WORKER_ID, workspaceId),
          home,
          linkedListing,
          false
        )
        expect(lostInstructions).not.toContain('Delegate code work to workers')
        expect(lostInstructions).toContain(linkedListing)
        expect(lostInstructions).toContain('## Bound Project')
        expect(restartedWiring.turnContext.launchedInstructions?.(LOST_WORKER_ID)).toBeNull()
      } finally {
        restartedWiring.turnContext.dispose?.()
      }
    } finally {
      wiring.turnContext.dispose?.()
    }
  })
})
