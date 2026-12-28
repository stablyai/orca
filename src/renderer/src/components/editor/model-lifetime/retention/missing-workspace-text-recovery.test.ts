import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { windowAcknowledgedSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { registerSessionWriteFlush } from '@/lib/workspace/persistence/open-draft-save'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { useAppStore } from '@/store/index'
import { registerPendingEditorFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { mergeFetchedWorktrees } from '@/store/slices/worktrees/listing/fetched-worktree-merge'
import { applyRemoveWorktreeSuccessState } from '@/store/slices/worktrees/teardown/remove-worktree-store-cleanup'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { persistedOpenFileSchema } from '../../../../../../shared/workspace-session/workspace-session-editor-schema'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import { showClosedUnsavedFilesToast } from '@/lib/editor/unsaved-files/closed-unsaved-files-toast'
import { recoverStrandedEditorDrafts } from './stranded-editor-draft-recovery'

const created = vi.hoisted((): string[] => [])
const reopenedTexts = vi.hoisted((): unknown[] => [])
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => ({ ok: true, result: {} })
}))
vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (
    path: string,
    worktreeId: string,
    _connectionId: unknown,
    _target: unknown,
    options: { recoveredDocument: { content?: string } }
  ) => {
    reopenedTexts.push(options.recoveredDocument.content)
    const relativePath = `recovered-${created.length}.md`
    created.push(worktreeId)
    const filePath = `${path}/${relativePath}`
    return { filePath, relativePath, worktreeId, language: 'markdown', mode: 'edit' }
  }
}))

const main = makeWorktree({ id: 'repo::/main', repoId: 'repo', path: '/main', hostId: 'local' })
const away = makeWorktree({ id: 'repo::/away', repoId: 'repo', path: '/away', hostId: 'local' })
const catalog = {
  repos: [{ id: 'repo', path: '/main', displayName: 'repo', badgeColor: 'blue', addedAt: 0 }],
  activeWorktreeId: main.id,
  activeWorkspaceExecutionHostId: 'local' as const,
  workspaceSessionReady: true,
  hydrationSucceeded: true,
  startupWorktreeRefreshCompleted: true
}

const savedRow = {
  filePath: '/away/a.txt',
  relativePath: 'a.txt',
  worktreeId: away.id,
  language: 'plaintext'
}

function open(text: string): void {
  useAppStore.setState({
    ...catalog,
    worktreesByRepo: { repo: [main, away] },
    detectedWorktreesByRepo: {},
    openFiles: [
      {
        id: '/away/a.txt',
        filePath: '/away/a.txt',
        relativePath: 'a.txt',
        worktreeId: away.id,
        language: 'plaintext',
        mode: 'edit',
        isDirty: true
      }
    ],
    editorDrafts: { '/away/a.txt': text }
  })
  recoverStrandedEditorDrafts()
}

function scan(worktrees: (typeof main)[], extra: Partial<DetectedWorktreeListResult> = {}): void {
  const { setState, getState } = useAppStore
  mergeFetchedWorktrees(setState, getState, {
    repoId: 'repo',
    hostId: 'local',
    ownerWasMissingAtStart: false,
    requestStartedWorktrees: getState().worktreesByRepo.repo,
    refresh: {
      status: 'admitted',
      executionHostId: 'local',
      result: {
        repoId: 'repo',
        authoritative: true,
        source: 'git',
        worktrees: worktrees.map((worktree) => ({
          ...worktree,
          ownership: 'orca-managed',
          selectedCheckout: false,
          visible: true
        })),
        ...extra
      }
    }
  })
}

const savedFiles = () => {
  const files = buildWorkspaceSessionPayload(useAppStore.getState()).openFilesByWorktree ?? {}
  return Object.fromEntries(
    Object.entries(files).map(([key, rows]) => [
      key,
      rows.map((row) => persistedOpenFileSchema.parse(row))
    ])
  )
}

const savedTexts = () =>
  Object.values(savedFiles())
    .flat()
    .map(({ dirtyDraftContent }) => dirtyDraftContent)

function restart(worktrees: (typeof main)[]): void {
  const openFilesByWorktree = savedFiles()
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    ...catalog,
    worktreesByRepo: { repo: worktrees }
  })
  useAppStore
    .getState()
    .hydrateEditorSession({ ...getDefaultWorkspaceSession(), openFilesByWorktree })
  recoverStrandedEditorDrafts()
}

/** A second, wrong copy would open through a lazily loaded module. */
const settled = () => vi.dynamicImportSettled()

let notice: Parameters<typeof toast.warning>[1]
beforeEach(() => {
  created.length = 0
  reopenedTexts.length = 0
  notice = undefined
  registerSessionWriteFlush(async () => {})
  vi.spyOn(toast, 'warning').mockImplementation((_title, options) => {
    notice = options
    return 'notice'
  })
  vi.spyOn(toast, 'dismiss').mockReturnValue('notice')
  vi.stubGlobal('window', {
    api: {
      session: { flush: async () => {} },
      worktrees: {},
      fs: {},
      repos: { removeForHost: async () => ({ removed: true }) }
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
})
afterEach(() => {
  notice?.onDismiss?.({ id: 'notice' })
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('opens the text once in its own workspace when that comes back, and takes the notice away', async () => {
  open('typed')
  scan([main])
  await vi.waitFor(() => expect(notice).toBeDefined())
  await settled()
  expect(created).toEqual([])

  scan([main, away])
  await vi.waitFor(() => expect(toast.dismiss).toHaveBeenCalledWith('notice'))
  scan([main, away])
  await settled()
  expect(created).toEqual([away.id])
  expect(savedTexts()).toEqual(['typed'])
})

it.each([
  ['still away', [main], main.id],
  ['back', [main, away], away.id]
] as const)(
  'opens the text once after the notice was dismissed and Orca restarted with the workspace %s',
  async (_name, worktrees, expected) => {
    open('typed')
    scan([main])
    await vi.waitFor(() => expect(notice).toBeDefined())
    Reflect.apply(notice!.onDismiss!, undefined, [undefined])

    restart([...worktrees])
    await vi.waitFor(() => expect(savedFiles()[expected]?.[0]?.dirtyDraftContent).toBe('typed'))
    await settled()
    restart([...worktrees])
    await settled()
    expect(created).toEqual([expected])
    expect(savedTexts()).toEqual(['typed'])
  }
)

it('offers a text in one notice when its file closes twice', () => {
  const draft = { ...savedRow, dirtyDraftContent: 'typed' }
  const file = { fileId: draft.filePath, filePath: draft.filePath, content: 'typed', draft }
  showClosedUnsavedFilesToast([file], 'away', 1)
  showClosedUnsavedFilesToast([{ ...file, draft: { ...draft } }], 'away', 2)
  expect(toast.warning).toHaveBeenCalledOnce()
})

it('keeps no copy of a text that the notice reopened', async () => {
  open('typed')
  scan([main])
  await vi.waitFor(() => expect(notice).toBeDefined())
  const reopen = Object.assign({ onClick: () => {} }, notice!.action).onClick
  Reflect.apply(reopen, undefined, [{ preventDefault() {} }])
  await vi.waitFor(() => expect(savedTexts()).toEqual([undefined]))
  scan([main, away])
  await settled()
  expect(created).toEqual([main.id])
})

function layoutOf(worktreeId: string, file: typeof savedRow) {
  const group = { id: `group ${worktreeId}`, tabIds: [`tab ${file.filePath}`] }
  const tab = {
    id: `tab ${file.filePath}`,
    kind: 'editor' as const,
    contentType: 'editor' as const,
    entityId: file.filePath,
    executionHostId: 'local' as const,
    createdAt: 0,
    customTitle: null,
    color: null
  }
  return {
    worktreeId,
    groups: [group],
    groupLayout: { type: 'leaf' as const, groupId: group.id },
    tabs: [tab],
    editorFiles: [{ ...file, worktreeId }],
    browserTabs: []
  }
}

function openFrames() {
  const frames = openWorkspaceLayoutFrameSync(useAppStore, {
    target: { kind: 'local' },
    draws: () => () => true
  })
  onTestFinished(frames.close)
  frames.start()
  return frames
}

it('offers the last text once when another client deletes the workspace', async () => {
  open('typed')
  const frames = openFrames()
  frames.receive({
    type: 'snapshot',
    workspaces: [{ key: away.id, layout: layoutOf(away.id, savedRow) }]
  })
  await settled()
  onTestFinished(
    registerPendingEditorFlush(savedRow.filePath, () =>
      useAppStore.getState().setEditorDraft(savedRow.filePath, 'typed last')
    )
  )
  frames.receive({ type: 'removed', key: away.id })
  await vi.waitFor(() => expect(notice).toBeDefined())
  expect(useAppStore.getState().openFiles).toEqual([])

  const reopen = Object.assign({ onClick: () => {} }, notice!.action).onClick
  Reflect.apply(reopen, undefined, [{ preventDefault() {} }])
  await vi.waitFor(() => expect(reopenedTexts).toEqual(['typed last']))
  await settled()
  expect(toast.warning).toHaveBeenCalledOnce()
})

it('offers the text of a deleted workspace when another open file holds the same text', async () => {
  open('typed')
  const otherRow = { ...savedRow, filePath: '/main/b.txt', relativePath: 'b.txt' }
  useAppStore.setState((state) => ({
    openFiles: [
      ...state.openFiles,
      { ...state.openFiles[0]!, ...otherRow, id: otherRow.filePath, worktreeId: main.id }
    ],
    editorDrafts: { ...state.editorDrafts, [otherRow.filePath]: 'typed' }
  }))
  const frames = openFrames()
  frames.receive({
    type: 'snapshot',
    workspaces: [
      { key: away.id, layout: layoutOf(away.id, savedRow) },
      { key: main.id, layout: layoutOf(main.id, otherRow) }
    ]
  })
  await settled()
  frames.receive({ type: 'removed', key: away.id })
  await vi.waitFor(() => expect(notice).toBeDefined())
  expect(useAppStore.getState().openFiles.map(({ id }) => id)).toEqual([otherRow.filePath])
})

it('opens a text once when its workspace returns while Reopen still runs', async () => {
  open('typed')
  scan([main])
  await vi.waitFor(() => expect(notice).toBeDefined())
  const reopen = Object.assign({ onClick: () => {} }, notice!.action).onClick
  Reflect.apply(reopen, undefined, [{ preventDefault() {} }])
  scan([main, away])
  await settled()
  expect(created).toHaveLength(1)
})

it('drops the text when the workspace was removed here, before or after it went missing', async () => {
  open('typed')
  scan([main], { removedInOrca: [away.id] })
  expect(savedTexts()).toEqual([])

  open('typed')
  scan([main])
  expect(savedTexts()).toEqual(['typed'])
  scan([main], { removedInOrca: [away.id] })
  expect(savedTexts()).toEqual([])

  open('typed')
  scan([main])
  applyRemoveWorktreeSuccessState(useAppStore.setState, away.id, new Set())
  expect(savedTexts()).toEqual([])
  await settled()
})

it('opens the text nowhere when the workspace is removed after a restart, before its host answered', async () => {
  open('typed')
  scan([main])
  // Not listed yet in the new run, so the text waits.
  restart([])
  await settled()
  expect(savedTexts()).toEqual(['typed'])
  applyRemoveWorktreeSuccessState(useAppStore.setState, away.id, new Set())
  scan([main], { removedInOrca: [away.id] })
  await settled()
  expect(savedTexts()).toEqual([])
  restart([main])
  await settled()
  expect(created).toEqual([])
})

it('drops both texts of one file when the workspace is removed after a restart', async () => {
  open('typed')
  scan([main])
  restart([])
  const [file] = savedFiles()[away.id]!
  const both = { ...file!, strandedDrafts: [{ ...file!, dirtyDraftContent: 'other' }] }
  useAppStore.getState().hydrateEditorSession({
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [away.id]: [both] }
  })
  expect(savedFiles()[away.id]).toMatchObject([
    { strandedDrafts: [{ dirtyDraftContent: 'other' }] }
  ])
  scan([main], { removedInOrca: [away.id] })
  await settled()
  expect(savedTexts()).toEqual([])
  expect(created).toEqual([])
})

it('drops the text when its project is removed while the workspace is missing', async () => {
  open('typed')
  scan([main])
  await vi.waitFor(() => expect(notice).toBeDefined())
  await useAppStore.getState().removeProject('repo', { hostId: 'local' })
  expect(useAppStore.getState().repos).toEqual([])
  expect(savedTexts()).toEqual([])
})

it('keeps the text of an archived workspace for its restore, also after a restart', async () => {
  open('typed')
  scan([main], { archivedInOrca: [away.id] })
  restart([])
  scan([main], { archivedInOrca: [away.id] })
  await settled()
  expect(created).toEqual([])
  expect(savedTexts()).toEqual(['typed'])

  scan([main, away])
  await vi.waitFor(() => expect(created).toEqual([away.id]))
  await settled()
  expect(savedTexts()).toEqual(['typed'])
})

const LIMIT = 16 * 1024 * 1024

/** What main took from the window's last save. */
function saves(dirtyDraftContent?: string): void {
  onTestFinished(() => windowAcknowledgedSessionEntries.forget('local'))
  windowAcknowledgedSessionEntries
    .diff('local', {
      openFilesByWorktree: { [away.id]: [{ ...savedRow, dirtyDraftContent }] }
    })
    .acknowledge()
}

it('says that a new text over the size limit is not kept', async () => {
  saves(undefined)
  open('x'.repeat(LIMIT + 1))
  scan([main])
  await vi.waitFor(() => expect(notice?.description).toContain('1 file is too large to keep'))
  expect(savedTexts()).toEqual([])
})

it('counts the texts it already keeps towards the limit', async () => {
  saves(undefined)
  open('x'.repeat(LIMIT))
  scan([main])
  expect(savedTexts()).toHaveLength(1)
  open('y')
  scan([main])
  await vi.waitFor(() => expect(notice?.description).toContain('1 file is too large to keep'))
  expect(savedTexts()).toEqual(['x'.repeat(LIMIT)])
})

it('keeps a text over the size limit that main had already saved', async () => {
  const text = 'x'.repeat(LIMIT + 1)
  saves(text)
  open(text)
  scan([main])
  await vi.waitFor(() => expect(notice).toBeDefined())
  expect(notice?.description).toBeUndefined()
  expect(savedTexts()).toEqual([text])
})
