// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { migrateWorktreeIdentityWithOpenEditors } from '@/lib/editor/file-operations/move-open-editors-with-workspace'
import { tabNamesFile } from '@/store/slices/editor/file-ids/placed-file-ids'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import {
  layoutSnapshotFrame,
  loadMainLayoutModel,
  publishedLayoutsOf
} from '@/runtime/workspace-layout/testing/main-loaded-layout-frames.test-fixture'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import { windowViewRecordOf } from '../../../../shared/workspace-layout/persistence/window-view-record'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceLayoutRecordChange } from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { windowViewSaveForMain } from '../../../../main/persistence/window-save-view'
import { projectWindowSessionForRead } from '../../../../main/runtime/window-ownership/window-view-session-read-projection'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import {
  createWindowOwnershipMoveInRehydrator,
  type WindowOwnershipMoveInRehydrator
} from './window-ownership-move-in-rehydrator'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const OWNER = 'repo::/new'
const PARENT = 'folder:parent'
const PATH = '/new/a.txt'
const MOVED_ID = 'editor:repo%3A%3A%2Fnew:local:%2Fnew%2Fa.txt'
const FILE = { filePath: PATH, relativePath: 'a.txt', worktreeId: OWNER, language: 'plaintext' }

/** Main's saved session after the move: the owner's draft, and the file id each workspace's tab names. */
function savedSession(tabs: Record<string, string>): WorkspaceSessionState {
  const keys = Object.keys(tabs)
  return {
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [OWNER]: [{ ...FILE, dirtyDraftContent: 'typed' }] },
    unifiedTabs: Object.fromEntries(
      keys.map((worktreeId) => [
        worktreeId,
        [
          {
            id: `tab-${worktreeId}`,
            entityId: tabs[worktreeId]!,
            groupId: `group-${worktreeId}`,
            worktreeId,
            contentType: 'editor',
            label: 'a.txt',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      ])
    ),
    tabGroups: Object.fromEntries(
      keys.map((worktreeId) => [
        worktreeId,
        [
          {
            id: `group-${worktreeId}`,
            worktreeId,
            activeTabId: `tab-${worktreeId}`,
            tabOrder: [`tab-${worktreeId}`]
          }
        ]
      ])
    )
  }
}

let main: TabsDrawnFromMain
let rehydrator: WindowOwnershipMoveInRehydrator

afterEach(() => {
  rehydrator.dispose()
  main.close()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
})

function own(keys: readonly string[]): void {
  setWindowOwnershipSnapshot({
    claims: [],
    ownerByWorkspace: Object.fromEntries(
      [OWNER, PARENT].map((key) => [
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key),
        keys.includes(key) ? currentWindowKey() : 'elsewhere'
      ])
    )
  })
}

/** Starts a window that holds `keys`, reading only its own workspaces as main serves them. */
async function startWindow(stored: WorkspaceSessionState, keys: readonly string[]): Promise<void> {
  const read = (workspaceKeys?: readonly string[]) =>
    projectWindowSessionForRead(
      stored,
      LOCAL_EXECUTION_HOST_ID,
      currentWindowKey(),
      (identity) => getWindowOwnershipSnapshot().ownerByWorkspace[identity] ?? 'elsewhere',
      true,
      undefined,
      undefined,
      workspaceKeys && new Set(workspaceKeys)
    )
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    workspaceSessionReady: true,
    repos: [
      { id: 'repo', path: '/new', kind: 'folder', displayName: 'p', badgeColor: '', addedAt: 1 }
    ],
    worktreesByRepo: {
      repo: [makeWorktree({ id: OWNER, repoId: 'repo', path: '/new', hostId: 'local' })]
    }
  })
  own(keys)
  const options = { additionalValidWorkspaceKeys: [PARENT] as const }
  useAppStore.getState().hydrateTabsSession(read(), options)
  useAppStore.getState().hydrateEditorSession(read(), options)
  main = await drawTabsFromMain(useAppStore)
  layoutApplyTestTransport.useMainModel(loadMainLayoutModel(LOCAL_EXECUTION_HOST_ID, stored))
  layoutApplyTestTransport.emitFrame(layoutSnapshotFrame(published()))
  await main.settle()
  rehydrator = createWindowOwnershipMoveInRehydrator({
    store: useAppStore,
    getSession: async (_hostId, request) => read(request?.workspaceKeys),
    acknowledged: { forget: () => {} },
    onResumeAfterHold: () => {},
    runHydration: (apply) => apply()
  })
}

const published = () => publishedLayoutsOf(layoutApplyTestTransport.mainModel!)

/** Main republishes one workspace alone, as any later change in it does. */
async function redraw(key: string): Promise<void> {
  layoutApplyTestTransport.emitFrame({
    type: 'records',
    epoch: `redraw-${key}`,
    seq: 1,
    workspaces: [{ key, change: 'layout', layout: published()[key]! }]
  })
  await main.settle()
}

/** The draft each tab reaches through its own file id, and every open file. */
function shown() {
  const { unifiedTabsByWorktree, openFiles, editorDrafts } = useAppStore.getState()
  return {
    files: openFiles.map((file) => [file.worktreeId, file.filePath]),
    drafts: Object.fromEntries(
      Object.entries(unifiedTabsByWorktree).map(([key, tabs]) => [
        key,
        tabs.map((tab) => editorDrafts[tab.entityId])
      ])
    )
  }
}

describe("a moved folder project's draft that another workspace shows", () => {
  it.each([
    { name: 'its project first', first: OWNER, second: PARENT, active: false },
    {
      name: 'its project first, into the workspace on screen',
      first: OWNER,
      second: PARENT,
      active: true
    },
    { name: 'its project last', first: PARENT, second: OWNER, active: false }
  ])('stays in every tab when a window gets $name', async ({ first, second, active }) => {
    for (const ownerTab of [undefined, PATH, MOVED_ID]) {
      await startWindow(
        savedSession({ [PARENT]: MOVED_ID, ...(ownerTab ? { [OWNER]: ownerTab } : {}) }),
        [first]
      )
      if (active) {
        useAppStore.setState({ activeWorktreeId: second })
      }
      own([OWNER, PARENT])
      await rehydrator.waitForWriteHold()
      await main.settle()
      const expected = {
        files: [[OWNER, PATH]],
        drafts: { [PARENT]: ['typed'], ...(ownerTab ? { [OWNER]: ['typed'] } : {}) }
      }
      expect(shown()).toEqual(expected)
      await redraw(OWNER)
      await redraw(PARENT)
      expect(shown()).toEqual(expected)
      rehydrator.dispose()
      main.close()
    }
  })

  it('keeps later typing in one copy when main redraws its project alone', async () => {
    const stored = savedSession({ [PARENT]: MOVED_ID, [OWNER]: '/new/own.txt' })
    const own = { ...FILE, filePath: '/new/own.txt', relativePath: 'own.txt' }
    stored.openFilesByWorktree![OWNER]!.push(own)
    await startWindow(stored, [OWNER, PARENT])
    useAppStore.getState().setEditorDraft(MOVED_ID, 'later')
    await redraw(OWNER)
    expect(shown()).toEqual({
      files: [
        [OWNER, PATH],
        [OWNER, '/new/own.txt']
      ],
      drafts: { [PARENT]: ['later'], [OWNER]: [undefined] }
    })
    expect(
      buildWorkspaceSessionPayload(useAppStore.getState()).openFilesByWorktree?.[OWNER]?.map(
        (file) => [file.filePath, file.dirtyDraftContent]
      )
    ).toEqual([
      [PATH, 'later'],
      ['/new/own.txt', undefined]
    ])
  })

  it.each([
    ['restored', 'typed'],
    ['typed and saved', 'later']
  ])('keeps a %s draft while its project moves, until main clears it', async (_name, draft) => {
    const own = { ...FILE, filePath: '/new/own.txt', relativePath: 'own.txt' }
    const stored = savedSession({ [PARENT]: PATH, [OWNER]: own.filePath })
    stored.openFilesByWorktree![OWNER]!.push(own)
    await startWindow(stored, [OWNER, PARENT])
    if (draft !== 'typed') {
      useAppStore.getState().setEditorDraft(PATH, draft)
    }

    const newOwner = 'repo::/moved'
    const file = { ...FILE, filePath: '/moved/a.txt', worktreeId: newOwner }
    const movedId = 'editor:repo%3A%3A%2Fmoved:local:%2Fmoved%2Fa.txt'
    const moved: WorkspaceSessionState = JSON.parse(
      JSON.stringify(stored).replaceAll('/new', '/moved')
    )
    moved.unifiedTabs![PARENT]![0]!.entityId = movedId
    moved.openFilesByWorktree![newOwner]![0]!.dirtyDraftContent = draft
    const layouts = publishedLayoutsOf(loadMainLayoutModel(LOCAL_EXECUTION_HOST_ID, moved))
    const parentLayout = layouts[PARENT]!
    parentLayout.tabs[0]!.editorView = { view: { mode: 'edit' }, file }
    const ownerLayout = {
      ...layouts[newOwner]!,
      editorDrafts: { [editorFileKey(file)]: { dirtyDraftContent: draft } }
    }
    let seq = 0
    const send = async (workspaces: WorkspaceLayoutRecordChange[]) => {
      seq += 1
      layoutApplyTestTransport.emitFrame({ type: 'records', epoch: 'moved', seq, workspaces })
      await main.settle()
    }
    let saved = moved
    /** The draft the parent's tab shows, and the one main holds after the window's next save. */
    const shownAndSaved = () => {
      const payload = buildWorkspaceSessionPayload(useAppStore.getState())
      const view = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, payload, null)
      saved = windowViewSaveForMain(saved, payload, LOCAL_EXECUTION_HOST_ID, view)
      const savedFile = saved.openFilesByWorktree?.[newOwner]?.find(
        (entry) => entry.filePath === file.filePath
      )
      return [shown().drafts[PARENT], savedFile?.dirtyDraftContent]
    }
    const parentDrawn = { key: PARENT, change: 'layout', layout: parentLayout } as const

    migrateWorktreeIdentityWithOpenEditors(
      { oldWorktreeId: OWNER, newWorktreeId: newOwner },
      LOCAL_EXECUTION_HOST_ID
    )
    await send([
      { key: OWNER, change: 'removed' },
      parentDrawn,
      { key: newOwner, change: 'layout', layout: ownerLayout }
    ])
    expect(shownAndSaved()).toEqual([[draft], draft])
    await send([parentDrawn])
    expect(shownAndSaved()).toEqual([[draft], draft])

    await send([{ key: newOwner, change: 'layout', layout: layouts[newOwner]! }])
    await send([parentDrawn])
    expect(shownAndSaved()).toEqual([[undefined], undefined])
  })

  it("is not renamed by a teammate's tab that names the same id", () => {
    const [tab] = savedSession({ [PARENT]: MOVED_ID }).unifiedTabs![PARENT]!
    const viewed = personWorkspaceKey({
      folderWorkspaceId: 'home',
      botId: 'bot',
      accountId: 'teammate'
    })
    expect(tabNamesFile({ [viewed]: [tab!] }, OWNER, MOVED_ID)).toBe(false)
    expect(tabNamesFile({ [PARENT]: [tab!] }, OWNER, MOVED_ID)).toBe(true)
  })
})
