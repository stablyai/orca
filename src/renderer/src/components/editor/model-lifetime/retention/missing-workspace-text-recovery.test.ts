import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { useAppStore } from '@/store/index'
import { mergeFetchedWorktrees } from '@/store/slices/worktrees/listing/fetched-worktree-merge'
import { applyRemoveWorktreeSuccessState } from '@/store/slices/worktrees/teardown/remove-worktree-store-cleanup'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { persistedOpenFileSchema } from '../../../../../../shared/workspace-session/workspace-session-editor-schema'
import { getDefaultWorkspaceSession } from '../../../../../../shared/orca-profiles/constants'
import type { DetectedWorktreeListResult } from '../../../../../../shared/worktree/types'
import { recoverStrandedEditorDrafts } from './stranded-editor-draft-recovery'

const created = vi.hoisted((): string[] => [])
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async () => ({ ok: true, result: {} })
}))
vi.mock('@/lib/editor/file-operations/create-untitled-markdown', () => ({
  createUntitledMarkdownFile: async (path: string, worktreeId: string) => {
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
  workspaceSessionReady: true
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
  notice = undefined
  vi.spyOn(toast, 'warning').mockImplementation((_title, options) => {
    notice = options
    return 'notice'
  })
  vi.spyOn(toast, 'dismiss').mockReturnValue('notice')
  vi.stubGlobal('window', {
    api: { session: {}, worktrees: {}, fs: {} },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true
  })
})
afterEach(() => {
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

it('says that a text over the size limit is not kept', async () => {
  open('x'.repeat(16 * 1024 * 1024 + 1))
  scan([main])
  await vi.waitFor(() => expect(notice?.description).toContain('1 file is too large to keep'))
  expect(savedTexts()).toEqual([])
})
