// The tabs of a workspace that stayed at the move, up to what its host accepts.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  assertOrcadMigrationDormantWorkspaceSessionReferences,
  parseOrcadMigrationDormantWorkspaceSession
} from '../../../../shared/orcad-migration/orcad-migration-dormant-session-validation'
import type { OrcadStayedTabsImport } from '../../../../shared/orcad-migration/orcad-stayed-tabs-import'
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
  unifiedTabs: {
    [LOCAL_ID]: [
      row('shell', 'terminal', 0),
      row('chat', 'agent-session', 1),
      { ...row(LOCAL_FILE_TAB, 'editor', 2), label: 'a.txt' }
    ]
  },
  tabGroups: {
    [LOCAL_ID]: [
      {
        id: 'g1',
        worktreeId: LOCAL_ID,
        activeTabId: 'chat',
        tabOrder: ['shell', 'chat', LOCAL_FILE_TAB]
      }
    ]
  },
  tabGroupLayouts: { [LOCAL_ID]: { type: 'leaf', groupId: 'g1' } },
  activeGroupIdByWorktree: { [LOCAL_ID]: 'g1' }
}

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
  sendTabs = vi.fn(async () => 'taken' as const)
  seedWslMoveCutover(
    profileDir,
    wslMoveCutoverFixture(
      'move-1',
      'retained',
      { unmovedWorktreePaths: ['Z:\\trees\\wt'] },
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
  expect(taken.unifiedTabs?.[HOST_ID]?.map(({ id }) => id)).toEqual(['shell', HOST_FILE_TAB])
  expect(taken.tabGroups?.[HOST_ID]?.[0]).toMatchObject({ tabOrder: ['shell', HOST_FILE_TAB] })
  expect(taken.openFilesByWorktree?.[HOST_ID]).toEqual([
    { filePath: HOST_FILE, relativePath: 'src/a.txt', worktreeId: HOST_ID, language: 'plaintext' }
  ])
  expect(taken.tabsByWorktree[HOST_ID]).toMatchObject([
    { id: 'shell', ptyId: null, startupCwd: '/mnt/z/trees/wt/src' }
  ])
  expect(taken.activeWorktreeId).toBeNull()
  expect(JSON.stringify(taken)).not.toMatch(/old output|typed before|wsl\.exe|Z:/)
  expect(notes).toEqual([{ textOpensAtNextStart: true, outputKept: true, chatsKept: true }])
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
    { tabsKept: 'host-outdated', textOpensAtNextStart: true },
    { tabsKept: 'not-taken', textOpensAtNextStart: true },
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
