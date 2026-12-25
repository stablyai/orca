import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { agentSessionRecordFixture } from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { createBotMemoryRecord } from './bot-memory-record'
import { localBotHomeFilesystem } from './bot-home'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { makeTestBot } from './bot.test-fixture'

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000003')
const LINKED_SKILLS = '## Skills from linked projects\n- demo'
const WORKER_INSTRUCTIONS =
  '## Skills from linked projects\n- demo\n\n## Bound Project\n\n' +
  'You are bound to the Orca project **Example**. Use this project as your default repository context when answering questions or starting workers.'

const bot = makeTestBot({ id: 'bot-1', projectId: 'proj-1' })
const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
const hostScope = { kind: 'local', hostId: 'local' } as const
const processIncarnation = structuredWorkerProcessIncarnation(SESSION)
let home: string
let db: OrchestrationDb

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-bot-home-worker-'))
  await writeFile(join(home, 'SOUL.md'), 'Unique soul marker\n')
  db = new OrchestrationDb(':memory:')
})

afterEach(async () => {
  structuredWorkerIdentities.clear()
  db.close()
  await rm(home, { recursive: true, force: true })
})

async function launch(orchestrationDb = () => db) {
  const wiring = botStructuredSessionWiring({
    store: () => ({
      getBots: () => [bot],
      getRepos: () => [],
      getProjects: () => [
        {
          id: 'proj-1',
          displayName: 'Example',
          badgeColor: '',
          sourceRepoIds: [],
          createdAt: 0,
          updatedAt: 0
        }
      ]
    }),
    bots: {
      endFirstRun: async () => {},
      memory: createBotMemoryRecord(localBotHomeFilesystem),
      setHome: async () => bot,
      homeCleared: async () => {}
    },
    chats: NO_BOT_CHAT_JOURNAL,
    work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
    turnReplied: () => {},
    orchestrationDb
  })
  const record = agentSessionRecordFixture()
  record.sessionId = SESSION
  record.location.workspaceId = workspaceId
  const instructions = await wiring.resolveSessionInstructions(record, home, LINKED_SKILLS, false)
  return { instructions, turnContext: wiring.turnContext.launchedInstructions?.(SESSION) }
}

function recordDispatch(): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'work' })
  return db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: testOrcaSessionId('coordinator') },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  }).dispatch.id
}

const WORKERS: Record<string, () => void> = {
  'registered by this process': () => {
    structuredWorkerIdentities.register({
      handle: mintStructuredWorkerHandle(),
      sessionId: SESSION,
      agent: 'claude',
      paneKey: mintStructuredWorkerPaneKey(SESSION),
      processIncarnation,
      worktreeId: workspaceId,
      hostScope
    })
  },
  'recorded before a restart': () => {
    db.createWorkerTerminalResourceStatement({
      dispatchId: recordDispatch(),
      worktreeId: workspaceId,
      terminalHandle: mintStructuredWorkerHandle(),
      paneKey: mintStructuredWorkerPaneKey(SESSION),
      processIncarnation,
      hostScope: JSON.stringify(hostScope),
      ownership: 'owned'
    })
  },
  'whose identity was lost': () => {
    db.db
      .prepare(
        'UPDATE dispatch_contexts SET assignee_orca_session_id = ?, process_incarnation = ? WHERE id = ?'
      )
      .run(SESSION, processIncarnation, recordDispatch())
  }
}

it.each(Object.keys(WORKERS))(
  "gives a worker %s only the bot's linked skills and Bound Project",
  async (worker) => {
    WORKERS[worker]?.()
    expect(await launch()).toEqual({ instructions: WORKER_INSTRUCTIONS, turnContext: null })
  }
)

it('keeps the coordinator instructions of a bot chat, also when the worker lookup fails', async () => {
  const chat = await launch()
  expect(chat.instructions).toContain('Unique soul marker')
  expect(chat.turnContext).not.toBeNull()

  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const unreadable = await launch(() => {
    throw new Error('database is not readable')
  })
  expect(unreadable.instructions).toBe(chat.instructions)
})
