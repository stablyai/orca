// The tabs of a workspace that stayed at the move, up to what its host accepts.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrowserWorkspace } from '../../../../shared/browser/workspaces/browser-workspace-types'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  assertOrcadMigrationDormantWorkspaceSessionReferences,
  parseOrcadMigrationDormantWorkspaceSession
} from '../../../../shared/orcad-migration/orcad-migration-dormant-session-validation'
import type {
  OrcadStayedTabsImport,
  OrcadStayedTabsImportResult
} from '../../../../shared/orcad-migration/orcad-stayed-tabs-import'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { pureClientDraftTabKey } from '../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { WslMoveStayedWorkspace } from '../../../../shared/wsl-move/wsl-move-stayed-workspace'
import { RemoteServerDesktopOverlayStore } from '../../../runtime/workspace-layout/remote-server-desktop-overlay-store'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import type * as HandOver from './wsl-move-staying-hand-over'

const ENV = 'wsl:Ubuntu'
const LOCAL_ID = 'app::Z:\\trees\\wt'
const HOST_ID = 'app::/mnt/z/Trees/wt'
const FILE = 'Z:\\trees\\wt\\src\\a.txt'
const HOST_FILE = '/mnt/z/trees/wt/src/a.txt'
const LEAF = '11111111-1111-4111-8111-111111111111'
const LOCAL_FILE_TAB = `editor:${encodeURIComponent(LOCAL_ID)}:local:${encodeURIComponent(FILE)}`
const HOST_FILE_TAB = `editor:${encodeURIComponent(HOST_ID)}:local:${encodeURIComponent(HOST_FILE)}`

const row = (id: string, contentType: Tab['contentType'], sortOrder: number): Tab => ({
  id,
  entityId: id,
  contentType,
  groupId: 'g1',
  worktreeId: LOCAL_ID,
  label: id,
  customLabel: null,
  color: null,
  sortOrder,
  createdAt: 0
})

const browserTab = (id: string, sessionProfileId?: string): BrowserWorkspace => ({
  id,
  worktreeId: LOCAL_ID,
  sessionProfileId,
  activePageId: null,
  pageIds: [],
  url: 'about:blank',
  title: '',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 0
})

const saved: WorkspaceSessionState = {
  ...getDefaultWorkspaceSession(),
  activeWorktreeId: LOCAL_ID,
  activeWorktreeIdsOnShutdown: [LOCAL_ID],
  tabsByWorktree: {
    [LOCAL_ID]: [
      {
        id: 'shell',
        ptyId: `${LOCAL_ID}@@1`,
        worktreeId: LOCAL_ID,
        title: 'Terminal 1',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 0,
        startupCwd: 'Z:\\trees\\wt\\src',
        shellOverride: 'wsl.exe'
      }
    ],
    'other::C:\\other': []
  },
  terminalLayoutsByTabId: {
    shell: {
      root: { type: 'leaf', leafId: LEAF },
      activeLeafId: LEAF,
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF]: `${LOCAL_ID}@@1` },
      buffersByLeafId: { [LEAF]: 'old output' }
    }
  },
  openFilesByWorktree: {
    [LOCAL_ID]: [
      {
        filePath: FILE,
        relativePath: 'src\\a.txt',
        worktreeId: LOCAL_ID,
        language: 'plaintext',
        dirtyDraftContent: 'typed before the move'
      }
    ]
  },
  browserTabsByWorktree: { [LOCAL_ID]: [browserTab('web')] },
  browserPagesByWorkspace: { web: [] },
  unifiedTabs: {
    [LOCAL_ID]: [
      row('shell', 'terminal', 0),
      row('chat', 'agent-session', 1),
      { ...row(LOCAL_FILE_TAB, 'editor', 2), label: 'a.txt' },
      row('web', 'browser', 3)
    ]
  },
  tabGroups: {
    [LOCAL_ID]: [
      {
        id: 'g1',
        worktreeId: LOCAL_ID,
        activeTabId: 'chat',
        tabOrder: ['shell', 'chat', LOCAL_FILE_TAB, 'web']
      }
    ]
  },
  tabGroupLayouts: { [LOCAL_ID]: { type: 'leaf', groupId: 'g1' } },
  activeGroupIdByWorktree: { [LOCAL_ID]: 'g1' }
}

const TAKEN: OrcadStayedTabsImportResult = { state: 'imported', notTaken: [] }

let profileDir: string
let overlay: RemoteServerDesktopOverlayStore
let handOver: typeof HandOver
let session: WorkspaceSessionState
let sendTabs: ReturnType<typeof vi.fn<HandOver.StayingHandOverPorts['sendTabs']>>
let notes: Omit<WslMoveStayedWorkspace, 'environmentId' | 'worktreeId' | 'distro'>[]

/** A new run of the app: nothing in memory survives. */
async function launch(): Promise<void> {
  overlay?.dispose()
  vi.resetModules()
  handOver = await import('./wsl-move-staying-hand-over')
  overlay = new RemoteServerDesktopOverlayStore()
  overlay.initialize(profileDir, {
    readMovedDrafts: (id) => handOver.readStayingHandOver(profileDir, id)?.release ?? null
  })
  await overlay.ready()
}

async function hostLists(isFolderMissing = false): Promise<void> {
  await handOver.handOverStayingWorkspaces(
    {
      userDataPath: profileDir,
      profile: {
        getWorkspaceSession: () => session,
        getSettings: () => ({}),
        getWorktreeMetaForHost: () => undefined
      },
      overlay,
      setHostName: async () => {},
      sendTabs,
      noteStayedWorkspace: ({ environmentId, worktreeId, distro: _distro, ...kept }) => {
        expect([environmentId, worktreeId]).toEqual([ENV, HOST_ID])
        notes.push(kept)
      }
    },
    {
      environmentId: ENV,
      repoId: 'app',
      worktrees: [
        {
          id: HOST_ID,
          path: '/mnt/z/Trees/wt',
          branch: 'refs/heads/feat',
          isNameAutomatic: false,
          isFolderMissing
        }
      ]
    }
  )
}

beforeEach(async () => {
  profileDir = mkdtempSync(join(tmpdir(), 'wsl-move-stayed-tabs-'))
  session = saved
  notes = []
  sendTabs = vi.fn(async () => TAKEN)
  seedWslMoveCutover(
    profileDir,
    wslMoveCutoverFixture(
      'move-1',
      'retained',
      { unmovedWorktreePaths: ['Z:\\TREES\\wt', 'Z:\\trees\\wt', 'z:\\Trees\\wt'] },
      { repoIds: ['app'] }
    )
  )
  await launch()
})

afterEach(() => {
  overlay.dispose()
  rmSync(profileDir, { recursive: true, force: true })
})

it('sends what the host accepts: Linux paths, no chat, process, output or unsaved text', async () => {
  await hostLists()
  const [environmentId, sent]: [string, OrcadStayedTabsImport] = sendTabs.mock.calls[0]!
  expect([environmentId, sent.migrationId, sent.worktreeId]).toEqual([ENV, 'move-1', HOST_ID])

  const taken = parseOrcadMigrationDormantWorkspaceSession(JSON.parse(JSON.stringify(sent.session)))
  assertOrcadMigrationDormantWorkspaceSessionReferences({
    session: taken,
    owns: (key) => key === HOST_ID,
    repositoryIds: new Set()
  })
  expect(taken.unifiedTabs?.[HOST_ID]?.map(({ id }) => id)).toEqual(['shell', HOST_FILE_TAB, 'web'])
  expect(taken.tabGroups?.[HOST_ID]?.[0]).toMatchObject({
    tabOrder: ['shell', HOST_FILE_TAB, 'web']
  })
  expect(taken.openFilesByWorktree?.[HOST_ID]).toEqual([
    { filePath: HOST_FILE, relativePath: 'src/a.txt', worktreeId: HOST_ID, language: 'plaintext' }
  ])
  expect(taken.tabsByWorktree[HOST_ID]).toMatchObject([
    { id: 'shell', ptyId: null, startupCwd: '/mnt/z/trees/wt/src' }
  ])
  expect(taken.browserTabsByWorktree?.[HOST_ID]).toMatchObject([{ id: 'web', worktreeId: HOST_ID }])
  expect(taken.activeWorktreeId).toBeNull()
  expect(JSON.stringify(taken)).not.toMatch(/old output|typed before|wsl\.exe|Z:/)
  expect(notes).toEqual([{ textOpensAtNextStart: true, outputKept: true, chatsKept: true }])
})

it.each<[string, OrcadStayedTabsImportResult, object]>([
  [
    'it left out the terminal of a workspace with tabs of its own',
    {
      state: 'imported',
      notTaken: [{ kind: 'terminal', id: 'shell', reason: 'has-own-tabs' }]
    },
    { tabsKept: 'host-has-tabs' }
  ],
  [
    'it left out a browser tab only',
    { state: 'imported', notTaken: [{ kind: 'browser', id: 'web', reason: 'has-own-tabs' }] },
    { tabsKept: 'host-has-tabs', outputKept: true }
  ],
  [
    'it shows the file already',
    { state: 'imported', notTaken: [{ kind: 'file', id: HOST_FILE, reason: 'already-open' }] },
    { outputKept: true }
  ],
  ['it can not say, after a repeat', { state: 'already-imported' }, { tabsKept: 'not-taken' }],
  [
    'it says after a lost answer that it took all',
    { state: 'already-imported', notTaken: [] },
    { outputKept: true }
  ]
])('says what the host took, not more: %s', async (_name, answer, said) => {
  sendTabs.mockResolvedValue(answer)
  await hostLists()
  await hostLists()
  const line = { ...said, textOpensAtNextStart: true, chatsKept: true }
  expect(notes).toEqual([line, line])
  expect(sendTabs).toHaveBeenCalledTimes(1)

  // What the host left out stays visible after a restart; the rest is told once.
  await launch()
  await hostLists()
  expect(notes.at(-1)).toEqual('tabsKept' in said ? { tabsKept: said.tabsKept } : {})
})

it('keeps the text of a file the host already shows without one, and opens it at the next start', async () => {
  sendTabs.mockResolvedValue({
    state: 'imported',
    notTaken: [{ kind: 'file', id: HOST_FILE, reason: 'already-open' }]
  })
  await hostLists()
  await launch()
  const texts = overlay.getMerged(ENV)?.openFilesWithDrafts?.[HOST_ID] ?? []
  expect(texts.map((file) => [file.filePath, file.dirtyDraftContent])).toEqual([
    [HOST_FILE, 'typed before the move']
  ])
  expect(session).toBe(saved)
})

it('leaves rows the host would refuse here, and sends the rest', async () => {
  const foreign = 'Z:\\trees\\wt\\notes.md'
  session = {
    ...saved,
    openFilesByWorktree: {
      [LOCAL_ID]: [
        ...saved.openFilesByWorktree![LOCAL_ID]!,
        {
          filePath: foreign,
          relativePath: 'notes.md',
          worktreeId: LOCAL_ID,
          language: 'markdown',
          runtimeEnvironmentId: 'elsewhere'
        }
      ]
    },
    markdownFrontmatterVisible: { [foreign]: false },
    browserTabsByWorktree: { [LOCAL_ID]: [browserTab('web', 'work')] },
    unifiedTabs: {
      [LOCAL_ID]: [
        ...saved.unifiedTabs![LOCAL_ID]!,
        { ...row('remote', 'terminal', 4), executionHostId: 'ssh:box' }
      ]
    }
  }
  await hostLists()
  const sent = sendTabs.mock.calls[0]![1].session
  assertOrcadMigrationDormantWorkspaceSessionReferences({
    session: parseOrcadMigrationDormantWorkspaceSession(JSON.parse(JSON.stringify(sent))),
    owns: (key) => key === HOST_ID,
    repositoryIds: new Set()
  })
  expect(sent.unifiedTabs?.[HOST_ID]?.map(({ id }) => id)).toEqual(['shell', HOST_FILE_TAB])
  expect(JSON.stringify(sent)).not.toMatch(/notes\.md|work"/)
  expect(notes).toMatchObject([{ tabsKept: 'not-taken', outputKept: true }])
})

it('sends a file saved twice, once with its text, as one', async () => {
  const [typed] = saved.openFilesByWorktree![LOCAL_ID]!
  const { dirtyDraftContent: _text, ...plain } = typed!
  session = { ...saved, openFilesByWorktree: { [LOCAL_ID]: [plain, typed!] } }
  await hostLists()
  expect(sendTabs.mock.calls[0]![1].session.openFilesByWorktree?.[HOST_ID]).toHaveLength(1)
})

it.each<[string, Partial<WorkspaceSessionState>]>([
  ['a browser tab', { browserTabsByWorktree: { [LOCAL_ID]: [browserTab('web')] } }],
  [
    'a terminal beside an empty tab bar',
    { tabsByWorktree: saved.tabsByWorktree, unifiedTabs: { [LOCAL_ID]: [] } }
  ]
])('sends a workspace that holds only %s', async (_name, own) => {
  session = { ...getDefaultWorkspaceSession(), ...own }
  await hostLists()
  expect(sendTabs).toHaveBeenCalledTimes(1)
})

it('brings the tabs over at a later start, once the host takes them', async () => {
  sendTabs.mockResolvedValueOnce({
    state: 'imported',
    notTaken: [{ kind: 'terminal', id: 'shell', reason: 'has-own-tabs' }]
  })
  await hostLists()
  await launch()
  await hostLists()
  expect(sendTabs).toHaveBeenCalledTimes(2)
  expect(sendTabs.mock.calls[1]).toEqual(sendTabs.mock.calls[0])
  expect(notes.at(-1)).toEqual({ outputKept: true })
})

it('says some tabs stay when the folder is saved under two spellings, and skips an empty one', async () => {
  const other = 'app::z:\\Trees\\wt'
  const empty = 'app::Z:\\TREES\\wt'
  const once = { ...saved, tabsByWorktree: { [empty]: [], ...saved.tabsByWorktree } }
  session = {
    ...once,
    browserTabsByWorktree: { ...saved.browserTabsByWorktree, [other]: [browserTab('web2')] }
  }
  await hostLists()
  expect(notes.at(-1)).toMatchObject({ tabsKept: 'not-taken' })

  session = once
  await launch()
  await hostLists()
  expect(sendTabs.mock.lastCall![1].session.tabsByWorktree[HOST_ID]).toHaveLength(1)
  expect(notes.at(-1)).toEqual({})
})

it('says once where the chats of a workspace without other tabs are', async () => {
  session = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: { [LOCAL_ID]: [row('chat', 'agent-session', 0)] }
  }
  await hostLists()
  await launch()
  await hostLists()
  expect(sendTabs).not.toHaveBeenCalled()
  expect(notes).toEqual([{ chatsKept: true }, {}])
})

it('sends the tabs once when the host lists again meanwhile, and calls nothing refused', async () => {
  let answer = (_taken: OrcadStayedTabsImportResult): void => {}
  sendTabs.mockReturnValue(new Promise((resolve) => (answer = resolve)))
  const first = hostLists()
  await vi.waitFor(() => expect(sendTabs).toHaveBeenCalled())
  await hostLists()
  expect(notes).toEqual([{ textOpensAtNextStart: true, chatsKept: true }])
  answer(TAKEN)
  await first
  expect(sendTabs).toHaveBeenCalledTimes(1)
})

it('sends the tabs once, also over a restart', async () => {
  await hostLists()
  await hostLists()
  await launch()
  await hostLists()
  expect(sendTabs).toHaveBeenCalledTimes(1)
  // Everything is on the host now, so nothing is left to say.
  expect(notes.at(-1)).toEqual({})
})

it('opens both texts, each once, when the user typed in the arrived tab before the restart', async () => {
  await hostLists()
  overlay.applyPatch(ENV, 'main', {
    draftsSet: {
      [pureClientDraftTabKey(HOST_ID, HOST_FILE)]: {
        filePath: HOST_FILE,
        relativePath: 'src/a.txt',
        worktreeId: HOST_ID,
        language: 'plaintext',
        dirtyDraftContent: 'typed on the host'
      }
    }
  })
  await launch()
  await hostLists()
  const texts = (overlay.getMerged(ENV)?.openFilesWithDrafts?.[HOST_ID] ?? []).map((file) => [
    file.filePath,
    file.dirtyDraftContent,
    ...(file.strandedDrafts ?? []).map((text) => text.dirtyDraftContent)
  ])
  expect(texts).toEqual([[HOST_FILE, 'typed on the host', 'typed before the move']])
})

it('keeps the tabs here for an older host or a failed call, and tries again', async () => {
  sendTabs.mockResolvedValueOnce('host-outdated')
  await hostLists()
  sendTabs.mockRejectedValueOnce(new Error('connection lost'))
  await hostLists()
  await hostLists()
  expect(notes).toEqual([
    { tabsKept: 'host-outdated', textOpensAtNextStart: true, chatsKept: true },
    { tabsKept: 'not-taken', textOpensAtNextStart: true, chatsKept: true },
    { textOpensAtNextStart: true, outputKept: true, chatsKept: true }
  ])
})

it('says what waits while the folder is missing, and nothing for a workspace without tabs', async () => {
  await hostLists(true)
  session = getDefaultWorkspaceSession()
  await hostLists(true)
  await hostLists()
  expect(sendTabs).not.toHaveBeenCalled()
  expect(notes).toEqual([{ tabsKept: 'folder-missing', textKept: true }, {}, {}])
})
