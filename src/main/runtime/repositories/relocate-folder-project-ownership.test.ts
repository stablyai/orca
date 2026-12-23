import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  workspaceIdentityOf,
  type WindowOwnershipPayload
} from '../../../shared/window-ownership/window-claims'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from '../../native-chat/agent-session-journal/database/journal-domain-migrations'
import {
  journalDatabasePath,
  journalDomainDatabasePath
} from '../../native-chat/agent-session-journal/database/journal-host-database'
import { journalSqlReaderPath } from '../../native-chat/agent-session-journal/journal-sql-worker-bundle.test-fixture'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import * as profilePaths from '../../orca-profiles/profile-storage-paths'
import { Store } from '../../persistence/loading-store/store'
import { makeTerminalTab } from '../../persistence/persistence-session-fixtures'
import {
  closeTestStores,
  createSqliteTestStore,
  makeRepo
} from '../../persistence/persistence-test-harness'
import Database from '../../sqlite/sync-database'
import * as workerPaths from '../../worker-threads/worker-thread-entry-path'
import { resolveAgentSessionLaunchDirectory } from '../agent-session/launch/agent-session-launch-directory'
import { retireAgentSessionRecordStore } from '../agent-session/records/agent-session-record-store-slot'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionRecordStoreSlot
} from '../agent-session/records/agent-session-record-store-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'

const NOW = 1_800_000_000_000
const EXTRA = '::workspace:12345678-1234-4234-8234-123456789abc'

const CHATS_LEFT = 'could not move the saved chats'

let sandbox: string
let oldPath: string
let newPath: string
let dataFile: string

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-move-')))
  oldPath = join(sandbox, 'proj')
  newPath = join(sandbox, 'moved')
  dataFile = join(sandbox, 'profile', 'data.json')
  await mkdir(join(oldPath, 'sub'), { recursive: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeChats()
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true })
})

async function closeChats(): Promise<void> {
  await retireAgentSessionRecordStore(async (opened) => {
    await opened?.journalDatabase.close()
  })
  await closeTestAgentSessionRecordStores()
}

async function openChats() {
  const { store } = await openTestAgentSessionRecordStoreSlot({
    stateDirectory: join(sandbox, 'chats'),
    hostId: 'local',
    logger: createStructuredAgentSessionLogger(),
    legacySessionTabIds: [],
    teammateHomeBots: () => []
  })
  return store
}

const at = (
  workspaceId: string,
  executionHostId: AgentSessionExecutionLocation['executionHostId'] = 'local'
): AgentSessionExecutionLocation => ({
  executionHostId,
  wslDistro: null,
  workspaceId,
  workspaceKind: workspaceId.startsWith('folder:') ? 'folder' : 'git-worktree'
})

async function saveChat(
  chats: Awaited<ReturnType<typeof openChats>>,
  sessionId: string,
  location: AgentSessionExecutionLocation,
  launchDirectory?: string
): Promise<void> {
  await chats.reserveOwner({
    sessionId,
    location,
    ...(launchDirectory ? { launchDirectory } : {}),
    provider: 'antigravity',
    accountHome: { variable: 'GEMINI_HOME', path: '/home/dev/.gemini' },
    expectedFence: null,
    spawnToken: `spawn-${sessionId}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'test' },
    operation: {
      callerKey: sessionId,
      operationId: `${NOW}-${'1'.repeat(32)}`,
      fingerprint: sessionId
    },
    now: NOW
  })
}

function openProject() {
  const store = createSqliteTestStore(Store, { dataFile })
  store.addRepo(makeRepo({ id: 'proj', kind: 'folder', path: oldPath }))
  for (const id of [`proj::${oldPath}`, `proj::${oldPath}${EXTRA}`]) {
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { displayName: 'Saved' })
  }
  return store
}

const locate = (runtime: OrcaRuntimeService) =>
  runtime.updateProjectHostSetup({ setupId: 'proj', updates: { path: newPath } })

it('moves the saved chats of every relocated workspace, with a chat folder inside it', async () => {
  const chats = await openChats()
  await saveChat(chats, 'session-root', at(`proj::${oldPath}`))
  await saveChat(chats, 'session-sub', at(`proj::${oldPath}`), join(oldPath, 'sub'))
  await saveChat(chats, 'session-extra', at(`proj::${oldPath}${EXTRA}`))
  await saveChat(chats, 'session-other', at(`other::${oldPath}`), join(oldPath, 'sub'))
  const runtime = new OrcaRuntimeService(openProject())
  await rename(oldPath, newPath)
  await locate(runtime)

  await closeChats()
  const reopened = await openChats()
  expect(reopened.listWorkspaceSessions(at(`proj::${newPath}`)).sessionIds).toEqual([
    'session-root',
    'session-sub'
  ])
  expect(reopened.listWorkspaceSessions(at(`proj::${newPath}${EXTRA}`)).sessionIds).toEqual([
    'session-extra'
  ])
  expect(reopened.getRecord('session-other')).toMatchObject({
    location: at(`other::${oldPath}`),
    launchDirectory: join(oldPath, 'sub')
  })
  const launchFolder = (sessionId: string) =>
    resolveAgentSessionLaunchDirectory(
      {
        store: reopened,
        resolveWorkspacePath: async (id) =>
          (await runtime.resolveStructuredAgentSessionLocalWorkspacePath(`id:${id}`))!
      },
      reopened.getRecord(sessionId)!
    )
  expect(
    await Promise.all(['session-root', 'session-sub', 'session-extra'].map(launchFolder))
  ).toEqual([newPath, join(newPath, 'sub'), newPath])
})

it('moves chats at the next start when the move stopped before they were saved', async () => {
  const store = openProject()
  const reusedId = `git::${join(sandbox, 'reused')}`
  store.addRepo(makeRepo({ id: 'git', kind: 'git', path: join(sandbox, 'git') }))
  store.setWorktreeMeta(
    hostWorktreeTarget({ id: `git::${join(sandbox, 'renamed')}`, hostId: 'local' }),
    { displayName: 'Renamed', priorWorktreeIds: [reusedId] }
  )
  const chats = await openChats()
  await saveChat(chats, 'session-root', at(`proj::${oldPath}`))
  await saveChat(chats, 'session-extra', at(`proj::${oldPath}${EXTRA}`))
  await saveChat(chats, 'session-git', at(reusedId))
  const failed = vi
    .spyOn(chats, 'rekeyWorkspaceLocations')
    .mockRejectedValue(new Error('database is locked'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await rename(oldPath, newPath)
  expect(await locate(new OrcaRuntimeService(store))).toMatchObject({ repo: { path: newPath } })
  expect(failed).toHaveBeenCalled()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(CHATS_LEFT), expect.anything())
  warn.mockRestore()
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  await closeChats()

  const reopened = await openChats()
  const restarted = new OrcaRuntimeService(createSqliteTestStore(Store, { dataFile }))
  await restarted.reconcileMigratedFolderWorkspaceSessions()
  expect(
    ['session-root', 'session-extra', 'session-git'].map(
      (id) => reopened.getRecord(id)?.location.workspaceId
    )
  ).toEqual([`proj::${newPath}`, `proj::${newPath}${EXTRA}`, reusedId])
})

const NEWER = 'journalWrittenByNewerOrca'
const DAMAGE = 'not a database '.repeat(500)
const PRIOR = 'folder:ws-1'
const OTHER = at('other::/other')
const DROP_SECOND_CHAT = `DELETE FROM agent_session_records WHERE session_id = 'session-1'`
it.each<{
  name: string
  chats: (oldPath: string) => AgentSessionExecutionLocation[]
  newerSql?: string
  olderFile?: 'copy' | 'damaged'
  damaged?: true
  refusal: string | null
}>([
  { name: 'chats only in another project', chats: () => [OTHER], refusal: null },
  {
    name: 'a chat in an extra workspace',
    chats: (path) => [OTHER, at(`proj::${path}${EXTRA}`)],
    refusal: NEWER
  },
  {
    name: 'a chat under an id from before the project upgrade',
    chats: () => [OTHER, at(PRIOR)],
    refusal: NEWER
  },
  {
    name: 'the same ids on another host and another folder workspace',
    chats: (path) => [at(PRIOR, 'ssh:box'), at(`proj::${path}`, 'ssh:box'), at('folder:ws-2')],
    refusal: null
  },
  {
    name: 'a chat this build cannot read',
    chats: () => [OTHER],
    newerSql: `INSERT INTO agent_session_records (session_id, record_json) VALUES ('session-new', '{"schemaVersion":99}')`,
    refusal: NEWER
  },
  {
    name: 'a tab whose chat is not listed',
    chats: () => [OTHER],
    newerSql: `INSERT INTO agent_session_tabs (tab_id, session_id, position) VALUES ('tab-new', 'session-new', 0)`,
    refusal: NEWER
  },
  {
    name: 'only another project in an older Orca’s file',
    chats: () => [OTHER],
    olderFile: 'copy',
    refusal: null
  },
  {
    name: 'a chat only in an older Orca’s file',
    chats: (path) => [OTHER, at(`proj::${path}`)],
    newerSql: DROP_SECOND_CHAT,
    olderFile: 'copy',
    refusal: NEWER
  },
  {
    name: 'a chat under an earlier id only in an older Orca’s file',
    chats: () => [OTHER, at(PRIOR)],
    newerSql: DROP_SECOND_CHAT,
    olderFile: 'copy',
    refusal: NEWER
  },
  {
    name: 'damage in an older Orca’s file',
    chats: () => [OTHER],
    olderFile: 'damaged',
    refusal: NEWER
  },
  { name: 'damage', chats: () => [OTHER], damaged: true, refusal: 'journalCorrupt' }
])('with a newer build’s database and $name', async (scenario) => {
  const { refusal } = scenario
  const chatDirectory = join(sandbox, 'chats')
  const chats = await openChats()
  for (const [index, location] of scenario.chats(oldPath).entries()) {
    await saveChat(chats, `session-${index}`, location)
  }
  await closeChats()
  const chatFile = journalDomainDatabasePath(chatDirectory)
  const olderFile = journalDatabasePath(chatDirectory)
  const files = scenario.olderFile ? [chatFile, olderFile] : [chatFile]
  if (scenario.olderFile === 'copy') {
    await copyFile(chatFile, olderFile)
  } else if (scenario.olderFile === 'damaged') {
    await writeFile(olderFile, DAMAGE)
  }
  if (scenario.damaged) {
    await writeFile(chatFile, DAMAGE)
  } else {
    const newer = new Database(chatFile)
    newer.exec(scenario.newerSql ?? '')
    newer.pragma(`user_version = ${JOURNAL_DOMAIN_SCHEMA_VERSION + 1}`)
    newer.close()
  }
  const savedChats = await Promise.all(files.map((file) => readFile(file)))

  vi.spyOn(profilePaths, 'getProfileUserDataPath').mockReturnValue(chatDirectory)
  vi.spyOn(workerPaths, 'resolveWorkerThreadEntryPath').mockImplementation((_layout, entry) =>
    join(dirname(journalSqlReaderPath()), entry)
  )
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const store = openProject()
  store.setWorktreeMeta(hostWorktreeTarget({ id: `proj::${oldPath}${EXTRA}`, hostId: 'local' }), {
    priorWorktreeIds: [PRIOR]
  })
  const runtime = new OrcaRuntimeService(store)
  vi.spyOn(runtime, 'openAgentSessionRecordStore').mockImplementation(openChats)
  const state = () =>
    JSON.stringify([store.getRepos(), store.getAllWorktreeMeta(), store.getWorkspaceSession()])
  const before = state()
  const events: string[] = []
  runtime.onClientEvent((event) => events.push(event.type))
  await rename(oldPath, newPath)

  if (refusal) {
    await expect(locate(runtime)).rejects.toMatchObject({
      message: expect.stringMatching(/^Cannot change the folder location .*\. .+\.$/),
      refusal: { code: 'agent_session_journal_unreadable', details: { reason: refusal } }
    })
    expect(state()).toBe(before)
    expect(events).toEqual([])
    await runtime.followRelocatedFolderProject('proj', [[`proj::${oldPath}`, `proj::${newPath}`]])
  } else {
    expect(await locate(runtime)).toMatchObject({ repo: { path: newPath } })
  }
  const warnings = warn.mock.calls.filter(([text]) => String(text).includes(CHATS_LEFT))
  expect(warnings).toHaveLength(refusal ? 1 : 0)
  for (const [index, file] of files.entries()) {
    const bytes = await readFile(file)
    expect(bytes.length).toBe(savedChats[index]!.length)
    expect(bytes.equals(savedChats[index]!)).toBe(true)
  }
})

it('keeps popped-out workspaces and their terminals in their windows', async () => {
  const oldIds = [`proj::${oldPath}`, `proj::${oldPath}${EXTRA}`]
  const newIds = [`proj::${newPath}`, `proj::${newPath}${EXTRA}`]
  const ws = (id: string) => workspaceIdentityOf('local', id)
  const store = openProject()
  store.patchWorkspaceSession({
    tabsByWorktree: Object.fromEntries(
      oldIds.map((id, i) => [
        id,
        [makeTerminalTab({ id: `tab-${i}`, worktreeId: id, ptyId: `pty-${i}` })]
      ])
    )
  })
  const runtime = new OrcaRuntimeService(store)
  const events: string[] = []
  const saved = new Map<string, WindowOwnershipPayload>()
  const ownership = runtime.windowOwnership
  ownership.setPorts({
    windows: {
      isLive: () => true,
      isReady: () => true,
      openWindow: () => true,
      waitUntilReady: async () => true,
      destroyWindow: () => {},
      closeWindow: () => {},
      focusWindow: () => true,
      requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
      notifyReleaseAborted: () => {},
      broadcastChanged: () => events.push('claims'),
      sendMoved: () => {},
      sendMoveFailed: () => {},
      getBounds: () => null,
      listRegisteredWindowKeys: () => ['main', 'win-0', 'win-1']
    },
    persistence: {
      setWindowPayload: (key, payload) => void saved.set(key, payload),
      clearWindowPayload: (key) => void saved.delete(key)
    }
  })
  await ownership.beginRestore(
    Promise.resolve(
      oldIds.map((workspaceKey, i) => ({
        windowKey: `win-${i}`,
        kind: 'workspace' as const,
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [{ kind: 'workspace' as const, hostId: 'local' as const, workspaceKey }],
          view: { activeWorkspace: { hostId: 'local' as const, workspaceKey }, activeRepoId: null }
        }
      }))
    )
  )
  await ownership.finishRestore(new Set(['main', 'win-0', 'win-1']))
  oldIds.forEach((id, i) => runtime.registerPty(`pty-${i}`, id))
  expect(oldIds.map((id) => ownership.ownerOf(ws(id)))).toEqual(['win-0', 'win-1'])

  const shown = [0, 1].map((i) => {
    const layouts = new Set<string>()
    runtime.subscribeWorkspaceLayoutsForWindow(`win-${i}`, (event) => {
      for (const change of event.type === 'records' ? event.workspaces : []) {
        if (change.change === 'removed') {
          layouts.delete(change.key)
        } else if (change.change === 'layout') {
          events.push('layout')
          layouts.add(change.key)
        }
      }
    })
    return layouts
  })
  runtime.onClientEvent((event) => {
    if (event.type === 'worktreesChanged') {
      events.push('rename')
    }
  })
  await rename(oldPath, newPath)
  events.length = 0
  await locate(runtime)

  expect(newIds.map((id) => ownership.ownerOf(ws(id)))).toEqual(['win-0', 'win-1'])
  expect([0, 1].map((i) => ownership.workspaceOfPty(`pty-${i}`))).toEqual(newIds.map(ws))
  expect([0, 1].map((i) => ownership.getWindowView(`win-${i}`).activeWorkspace)).toEqual(
    newIds.map((workspaceKey) => ({ hostId: 'local', workspaceKey }))
  )
  expect([0, 1].map((i) => saved.get(`win-${i}`)?.claims)).toEqual(
    newIds.map((workspaceKey) => [{ kind: 'workspace', hostId: 'local', workspaceKey }])
  )
  expect(shown.map((layouts) => [...layouts])).toEqual(newIds.map((id) => [id]))
  expect(events.slice(0, 2)).toEqual(['rename', 'rename'])
  expect(events).toContain('layout')
  expect(events).toContain('claims')
})
