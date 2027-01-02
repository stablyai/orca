import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Bot } from '#shared/bot-types'
import type { Project } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { linkedSkillsSection } from '../../native-chat/native-chat-skill-roots'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { initOrcaProfilePaths } from '../../orca-profiles/profile-storage-paths'
import { createBotMemoryRecord } from '../soul-memory/bot-memory-record'
import { BotSoulRecord } from '../soul-memory/bot-soul-record'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { botStructuredSessionWiring } from '../chats/bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from '../turns/bot-turn-rows'
import { makeTestBot } from '../core/bot.test-fixture'

const distro = vi.hoisted(() => ({ stopped: false }))
vi.mock('../../wsl/filesystem/wsl-path-blocked-distro', () => ({
  blockedWslDistroForPath: async () =>
    distro.stopped ? { distro: 'Ubuntu', state: 'stopped' } : null
}))

const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000003')
const TASK: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'do the task' }]
}
const WORKER_SKILLS =
  '## Skills from linked projects\n\nSkills from Example repo: use them when they fit your task.'
const WORKER_INSTRUCTIONS =
  `${WORKER_SKILLS}\n\n## Bound Project\n\n` +
  'You are bound to the Orca project **Example**. Use this project as your default repository context when answering questions or starting workers.'

const bot = makeTestBot({ id: 'bot-1', projectId: 'proj-1', skillProjects: ['repo-1'] })
const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
const hostScope = { kind: 'local', hostId: 'local' } as const
const processIncarnation = structuredWorkerProcessIncarnation(SESSION)
let home: string
let skillFile: string
let db: OrchestrationDb

beforeEach(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), 'orca-bot-home-worker-')))
  setAppEnvironment({
    getPath: () => join(home, 'user-data'),
    getAppPath: () => home,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  initOrcaProfilePaths()
  const skill = join(home, 'repo', '.agents', 'skills', 'demo')
  skillFile = join(skill, 'SKILL.md')
  await mkdir(skill, { recursive: true })
  await writeFile(skillFile, '---\nname: demo\ndescription: Runs the demo\n---\n')
  await writeFile(join(home, 'SOUL.md'), 'Unique soul marker\n')
  db = new OrchestrationDb(':memory:')
})

afterEach(async () => {
  distro.stopped = false
  structuredWorkerIdentities.clear()
  db.close()
  await rm(home, { recursive: true, force: true })
})

const defaultRepos = (): Repo[] => [
  {
    id: 'repo-1',
    path: join(home, 'repo'),
    displayName: 'Example repo',
    badgeColor: '',
    addedAt: 0
  }
]
const defaultProjects = (): Project[] => [
  {
    id: 'proj-1',
    displayName: 'Example',
    badgeColor: '',
    sourceRepoIds: [],
    createdAt: 0,
    updatedAt: 0
  }
]

async function launch(
  orchestrationDb = () => db,
  options: {
    bot?: () => Bot
    repos?: () => readonly Repo[]
    projects?: () => Project[]
    workspaceId?: string
    sessionId?: ReturnType<typeof testOrcaSessionId>
    resumed?: boolean
    sessionRecords?: () => {
      getRecord: (sessionId: string) => ReturnType<typeof agentSessionConversationView> | null
      latestClearedFrom?: (sessionId: string) => string | null
      listRecords?: () => ReturnType<typeof agentSessionConversationView>[]
    }
  } = {}
) {
  const currentBot = options.bot ?? (() => bot)
  const wiring = botStructuredSessionWiring({
    store: () => ({
      getBots: () => [currentBot()],
      getRepos: options.repos ?? defaultRepos,
      getProjects: options.projects ?? defaultProjects
    }),
    bots: {
      endFirstRun: async () => {},
      memory: createBotMemoryRecord(localBotHomeFilesystem),
      soul: new BotSoulRecord(localBotHomeFilesystem, () => undefined),
      setHome: async () => currentBot(),
      homeCleared: async () => {}
    },
    chats: NO_BOT_CHAT_JOURNAL,
    work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null, lookTurnIsQuiet: () => false },
    turnReplied: () => {},
    orchestrationDb,
    ...(options.sessionRecords ? { sessionRecords: options.sessionRecords } : {})
  })
  const record = agentSessionRecordFixture()
  record.sessionId = options.sessionId ?? SESSION
  record.provider = 'codex'
  if (!options.resumed) {
    record.providerHandleChain = []
  }
  record.location.workspaceId = options.workspaceId ?? workspaceId
  const linked = await wiring.resolveSessionLinkedSkills(record)
  const section = linkedSkillsSection(linked, [])
  const instructions = await wiring.resolveSessionInstructions(record, home, section, false)
  return { wiring, linked, instructions, record }
}

function linkWorkerToCreator(creatorSession: ReturnType<typeof testOrcaSessionId>): void {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
  const dispatchId = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: creatorSession },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  }).dispatch.id
  db.db
    .prepare(
      'UPDATE dispatch_contexts SET assignee_orca_session_id = ?, process_incarnation = ? WHERE id = ?'
    )
    .run(SESSION, processIncarnation, dispatchId)
}

function recordDispatch(): string {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'work' })
  return db.workerStarts.createStartingWorkerDispatch({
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
    db.workerTerminals.createWorkerTerminalResourceStatement({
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
    const { wiring, instructions } = await launch()
    expect(instructions).toBe(WORKER_INSTRUCTIONS)
    expect(wiring.turnContext.launchedInstructions?.(SESSION)).toBeNull()
    expect(await wiring.turnContext.plan(SESSION, TASK)).toBeNull()
  }
)

it('lists the skills on the turns of a worker whose agent refused the skill folder, until it took them', async () => {
  WORKERS['registered by this process']?.()
  const { wiring, linked } = await launch()
  const { turnContext } = wiring
  wiring.reportSessionLinkedSkills(SESSION, linkedSkillsSection(linked, linked.projects))

  const listed = await turnContext.launchUpdate?.(SESSION, TASK, null, 'send-1')
  expect(listed?.text).toBe(
    '[The skills from your linked projects, as they are now; this replaces any earlier list.]\n\n' +
      `${WORKER_SKILLS}\n\n` +
      'These are not loaded as your skills. When one fits, read its SKILL.md first:\n' +
      `- Example repo:\n  - demo: Runs the demo → ${skillFile}`
  )
  listed?.given({ instructionsRecorded: false })
  expect(await turnContext.plan(SESSION, TASK, null, 'send-2')).toBeNull()

  turnContext.unrun?.(SESSION, 'send-1')
  const resent = await turnContext.plan(SESSION, TASK, null, 'send-3')
  expect(resent?.text).toBe(listed?.text)
  turnContext.compacted?.(SESSION)
  resent?.given({ instructionsRecorded: false })
  expect((await turnContext.plan(SESSION, TASK, null, 'send-4'))?.text).toBe(listed?.text)
})

it('keeps the coordinator instructions of a bot chat, also when the worker lookup fails', async () => {
  const chat = await launch()
  expect(chat.instructions).toContain('Unique soul marker')
  expect(chat.instructions).toContain(
    "Skills from Example repo: use them to plan and drive that project's work; code work still goes to a worker in that project, which has them too; name the skill in the spec."
  )
  expect(chat.wiring.turnContext.launchedInstructions?.(SESSION)).not.toBeNull()

  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const unreadable = await launch(() => {
    throw new Error('database is not readable')
  })
  expect(unreadable.instructions).toBe(chat.instructions)
})

it('leaves a linked project in a stopped WSL distro unread, and lists its skills once it runs', async () => {
  WORKERS['registered by this process']?.()
  distro.stopped = true
  const { wiring, linked } = await launch()
  const { turnContext } = wiring
  expect(linked.projects).toEqual([])
  expect(await turnContext.plan(SESSION, TASK, null, 'send-1')).toBeNull()

  distro.stopped = false
  const listed = await turnContext.plan(SESSION, TASK, null, 'send-2')
  expect(listed?.text).toContain('- Example repo: demo')
})

it('gives a worker in a linked folder its project instructions and skills, without a non-unique alias', async () => {
  const linkedFolder = join(home, 'linked project')
  await mkdir(linkedFolder, { recursive: true })
  await writeFile(join(linkedFolder, 'AGENTS.md'), 'Linked project rules marker\n')
  const linkedWorkspaceId = folderWorkspaceKey('linked-workspace')
  structuredWorkerIdentities.register({
    handle: mintStructuredWorkerHandle(),
    sessionId: SESSION,
    agent: 'claude',
    paneKey: mintStructuredWorkerPaneKey(SESSION),
    processIncarnation,
    worktreeId: linkedWorkspaceId,
    hostScope
  })
  const creatorSession = testOrcaSessionId('00000000-0000-4000-8000-000000000004')
  linkWorkerToCreator(creatorSession)
  const creatorRecord = agentSessionRecordFixture()
  creatorRecord.sessionId = creatorSession
  creatorRecord.location.workspaceId = workspaceId
  const linkedRepo: Repo = {
    id: 'linked-repo',
    path: linkedFolder,
    displayName: 'Linked Repo',
    badgeColor: '',
    addedAt: 0,
    kind: 'folder'
  }
  const duplicateRepo: Repo = {
    ...linkedRepo,
    path: join(home, 'remote-linked'),
    displayName: 'Remote Linked',
    executionHostId: 'ssh:box'
  }
  const linkedProject: Project = {
    id: 'proj-linked',
    displayName: 'Linked',
    badgeColor: '',
    kind: 'folder',
    sourceRepoIds: ['linked-repo'],
    config: { instructionsPath: 'AGENTS.md' },
    createdAt: 0,
    updatedAt: 0
  }
  let currentBot = makeTestBot({
    id: 'bot-1',
    projectId: 'proj-1',
    skillProjects: ['repo-1'],
    linkedProjects: [
      { projectId: 'proj-linked', displayName: 'Linked', folders: [{ path: linkedFolder }] }
    ]
  })
  const { instructions, wiring, record } = await launch(undefined, {
    bot: () => currentBot,
    repos: () => [...defaultRepos(), linkedRepo, duplicateRepo],
    projects: () => [...defaultProjects(), linkedProject],
    workspaceId: linkedWorkspaceId,
    sessionRecords: () => ({
      getRecord: (sessionId) =>
        sessionId === creatorSession ? agentSessionConversationView(creatorRecord) : null
    })
  })
  expect(instructions).toContain('## Linked Folder Projects')
  expect(instructions).toContain('Linked project rules marker')
  expect(instructions).toContain(`--worktree 'id:linked-repo::${linkedFolder}'`)
  expect(instructions).not.toContain('--worktree project:Linked')
  expect(instructions).toContain('Skills from Example repo')
  expect(wiring.turnContext.launchedInstructions?.(SESSION)).toBeNull()

  currentBot = { ...currentBot, linkedProjects: [] }
  record.providerHandleChain = agentSessionRecordFixture().providerHandleChain
  const linked = await wiring.resolveSessionLinkedSkills(record)
  await wiring.resolveSessionInstructions(record, home, linkedSkillsSection(linked, []), false)
  const update = await wiring.turnContext.plan(SESSION, TASK, null, 'send-1')
  expect(update?.text).toContain('no linked Folder Projects now')
  update?.given({ instructionsRecorded: false })
  expect(await wiring.turnContext.plan(SESSION, TASK, null, 'send-2')).toBeNull()
})

it('resolves a cleared worker successor through its lineage root to the originating bot', async () => {
  const successor = testOrcaSessionId('00000000-0000-4000-8000-000000000005')
  const linkedFolder = join(home, 'successor-linked')
  await mkdir(linkedFolder, { recursive: true })
  const linkedWorkspaceId = folderWorkspaceKey('successor-workspace')
  structuredWorkerIdentities.register({
    handle: mintStructuredWorkerHandle(),
    sessionId: successor,
    agent: 'claude',
    paneKey: mintStructuredWorkerPaneKey(successor),
    processIncarnation: structuredWorkerProcessIncarnation(successor),
    worktreeId: linkedWorkspaceId,
    hostScope
  })
  const creatorSession = testOrcaSessionId('00000000-0000-4000-8000-000000000006')
  linkWorkerToCreator(creatorSession)
  const creatorRecord = agentSessionRecordFixture()
  creatorRecord.sessionId = creatorSession
  creatorRecord.location.workspaceId = workspaceId
  const linkedRepo: Repo = {
    id: 'successor-repo',
    path: linkedFolder,
    displayName: 'Successor repo',
    badgeColor: '',
    addedAt: 0,
    kind: 'folder'
  }
  const linkedProject: Project = {
    id: 'proj-successor',
    displayName: 'Successor',
    badgeColor: '',
    kind: 'folder',
    sourceRepoIds: ['successor-repo'],
    createdAt: 0,
    updatedAt: 0
  }
  const linkedBot = makeTestBot({
    id: 'bot-1',
    projectId: 'proj-1',
    skillProjects: ['repo-1'],
    linkedProjects: [
      { projectId: 'proj-successor', displayName: 'Successor', folders: [{ path: linkedFolder }] }
    ]
  })
  const { instructions, linked } = await launch(undefined, {
    bot: () => linkedBot,
    repos: () => [...defaultRepos(), linkedRepo],
    projects: () => [...defaultProjects(), linkedProject],
    workspaceId: linkedWorkspaceId,
    sessionId: successor,
    sessionRecords: () => ({
      getRecord: (sessionId) =>
        sessionId === creatorSession ? agentSessionConversationView(creatorRecord) : null,
      latestClearedFrom: (sessionId) => (sessionId === successor ? SESSION : null)
    })
  })
  expect(instructions).toContain('## Linked Folder Projects')
  expect(instructions).toContain('### Successor')
  expect(linkedSkillsSection(linked, [])).toContain('Skills from Example repo')
})

it('refreshes linked-project context on the next Home Chat turn after links change', async () => {
  const linkedFolder = join(home, 'linked-chat-project')
  await mkdir(linkedFolder, { recursive: true })
  await writeFile(join(linkedFolder, 'AGENTS.md'), 'Linked chat rules marker\n')
  const linkedRepo: Repo = {
    id: 'linked-chat-repo',
    path: linkedFolder,
    displayName: 'Linked Chat',
    badgeColor: '',
    addedAt: 0,
    kind: 'folder'
  }
  const linkedProject: Project = {
    id: 'proj-linked-chat',
    displayName: 'Linked Chat',
    badgeColor: '',
    kind: 'folder',
    sourceRepoIds: ['linked-chat-repo'],
    config: { instructionsPath: 'AGENTS.md' },
    createdAt: 0,
    updatedAt: 0
  }
  let currentBot = makeTestBot({ id: 'bot-1', linkedProjects: [] })
  let currentProject = linkedProject
  const { wiring, instructions } = await launch(undefined, {
    bot: () => currentBot,
    repos: () => [linkedRepo],
    projects: () => [currentProject]
  })
  expect(instructions).not.toContain('Linked chat rules marker')

  currentBot = {
    ...currentBot,
    linkedProjects: [
      {
        projectId: 'proj-linked-chat',
        displayName: 'Linked Chat',
        folders: [{ path: linkedFolder }]
      }
    ]
  }
  const linked = await wiring.turnContext.plan(SESSION, TASK, null, 'send-1')
  expect(linked?.text).toContain('Linked chat rules marker')
  expect(linked?.text).toContain('replaces any earlier Linked Folder Projects')
  expect(linked?.text).toContain("--worktree 'project:Linked Chat'")
  linked?.given({ instructionsRecorded: false })
  wiring.turnContext.unrun?.(SESSION, 'send-1')
  const retried = await wiring.turnContext.plan(SESSION, TASK, null, 'send-2')
  expect(retried?.text).toContain('Linked chat rules marker')
  retried?.given({ instructionsRecorded: false })
  const settled = await wiring.turnContext.plan(SESSION, TASK, null, 'send-3')
  expect(settled?.text ?? '').not.toContain('Linked chat rules marker')

  currentProject = { ...currentProject, displayName: 'Shipping Chat' }
  const renamed = await wiring.turnContext.plan(SESSION, TASK, null, 'send-4')
  expect(renamed?.text).toContain('### Shipping Chat')
  renamed?.given({ instructionsRecorded: false })
  const renamedSettled = await wiring.turnContext.plan(SESSION, TASK, null, 'send-5')
  expect(renamedSettled?.text ?? '').not.toContain('Shipping Chat')

  currentBot = { ...currentBot, linkedProjects: [] }
  const unlinked = await wiring.turnContext.plan(SESSION, TASK, null, 'send-6')
  expect(unlinked?.text).toContain('no linked Folder Projects now')
})
