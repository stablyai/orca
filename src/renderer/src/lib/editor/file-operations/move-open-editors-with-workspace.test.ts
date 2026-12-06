// @vitest-environment happy-dom
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import {
  loadMainLayoutModel,
  publishedLayoutsOf
} from '@/runtime/workspace-layout/testing/main-loaded-layout-frames.test-fixture'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { migrateWorkspaceSessionWorktreeIdentity } from '../../../../../main/persistence/tracking-repos/worktree-identity-session-migration'
import { buildHydratedEditorSessionState } from '@/store/slices/editor/hydration/hydrated-editor-session-state'
import type { AppState } from '@/store/types'
import { migrateWorktreeIdentityWithOpenEditors } from './move-open-editors-with-workspace'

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

let main: TabsDrawnFromMain

describe('migrateWorktreeIdentityWithOpenEditors', () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    main = await drawTabsFromMain(useAppStore)
  })

  afterEach(() => main.close())

  const open = (
    filePath: string,
    worktreeId: string,
    diff = false,
    placementWorkspaceId?: string
  ): void => {
    useAppStore.getState().openFile(
      {
        filePath,
        relativePath: filePath.split(/[\\/]/).pop()!,
        worktreeId,
        runtimeEnvironmentId: null,
        language: 'plaintext',
        ...(diff
          ? { mode: 'diff' as const, diffSource: 'staged' as const }
          : { mode: 'edit' as const })
      },
      { suppressActiveRuntimeFallback: true, placementWorkspaceId }
    )
  }

  const migrateAndListPaths = async (oldWorktreeId: string, newWorktreeId: string) => {
    await main.settle()
    migrateWorktreeIdentityWithOpenEditors({ oldWorktreeId, newWorktreeId }, undefined)
    await main.settle()
    return useAppStore
      .getState()
      .openFiles.map((f) => f.filePath)
      .sort()
  }

  it('keeps a file at its old path when its destination is open and moves the others', async () => {
    open('/old/a.txt', 'repo::/old')
    open('/old/b.txt', 'repo::/old')
    open('/new/a.txt', 'repo::/new')
    expect(await migrateAndListPaths('repo::/old', 'repo::/new')).toEqual([
      '/new/a.txt',
      '/new/b.txt',
      '/old/a.txt'
    ])
  })

  it('matches a Windows destination written with the destination separators', async () => {
    open('C:\\old\\a.txt', 'repo::C:\\old')
    open('C:\\old\\b.txt', 'repo::C:\\old')
    open('C:\\new\\a.txt', 'repo::C:\\new')
    expect(await migrateAndListPaths('repo::C:\\old', 'repo::C:\\new')).toEqual([
      'C:\\new\\a.txt',
      'C:\\new\\b.txt',
      'C:\\old\\a.txt'
    ])
  })

  it('moves a diff whose new path is open only as an edit tab', async () => {
    open('/old/a.txt', 'repo::/old', true)
    open('/new/a.txt', 'repo::/new')
    await migrateAndListPaths('repo::/old', 'repo::/new')
    expect(
      useAppStore
        .getState()
        .openFiles.map(({ filePath, mode }) => `${mode} ${filePath}`)
        .sort()
    ).toEqual(['diff /new/a.txt', 'edit /new/a.txt'])
  })

  it('keeps a file whose new path a kept file still holds, through a chain', async () => {
    open('/parent/old/old/a.txt', 'repo::/parent/old')
    open('/parent/old/a.txt', 'repo::/parent/old')
    open('/parent/old/b.txt', 'repo::/parent/old')
    open('/parent/a.txt', 'repo::/parent')
    expect(await migrateAndListPaths('repo::/parent/old', 'repo::/parent')).toEqual([
      '/parent/a.txt',
      '/parent/b.txt',
      '/parent/old/a.txt',
      '/parent/old/old/a.txt'
    ])
  })

  describe('after main moved a folder project', () => {
    const OLD = 'repo::/old'
    const NEW = 'repo::/new'
    const EXTRA = '::workspace:12345678-1234-4234-8234-123456789abc'

    const type = (text: (worktreeId: string) => string): void => {
      const { openFiles, setEditorDraft, markFileDirty } = useAppStore.getState()
      for (const file of openFiles.filter((f) => f.mode === 'edit')) {
        setEditorDraft(file.id, text(file.worktreeId))
        markFileDirty(file.id, true)
      }
    }

    const drafts = (state: Pick<AppState, 'openFiles' | 'editorDrafts'> = useAppStore.getState()) =>
      state.openFiles
        .filter((file) => file.mode === 'edit')
        .map((file) => [file.worktreeId, file.filePath, state.editorDrafts[file.id]])
        .sort()

    const relocate = async (suffixes: string[], replyFirst: boolean): Promise<void> => {
      useAppStore.setState({
        repos: [
          { id: 'repo', path: '/old', kind: 'folder', displayName: 'p', badgeColor: '', addedAt: 1 }
        ]
      })
      await main.settle()
      const before = layoutApplyTestTransport.mainModel!.workspaces
      let session = buildWorkspaceSessionPayload(useAppStore.getState())
      for (const suffix of suffixes) {
        session = migrateWorkspaceSessionWorktreeIdentity(session, OLD + suffix, NEW + suffix, {
          moveFolderPaths: true
        })!
      }
      const model = loadMainLayoutModel('local', session)
      for (const suffix of suffixes) {
        const { editorViews } = before[OLD + suffix]!
        Object.assign(model.workspaces[NEW + suffix]!, { editorViews })
      }
      layoutApplyTestTransport.useMainModel(model)
      layoutApplyTestTransport.answerWith('pending')
      type((worktreeId) => `typed ${worktreeId}`)
      for (const suffix of suffixes) {
        migrateWorktreeIdentityWithOpenEditors(
          { oldWorktreeId: OLD + suffix, newWorktreeId: NEW + suffix },
          undefined
        )
      }
      const reply = async (): Promise<void> => {
        layoutApplyTestTransport.answerWith('apply')
        layoutApplyTestTransport.answerPending()
        await main.settle()
      }
      if (replyFirst) {
        await reply()
      }
      layoutApplyTestTransport.emitFrame({
        type: 'records',
        epoch: 'relocation',
        seq: 1,
        workspaces: [
          ...suffixes.map((suffix) => ({ key: OLD + suffix, change: 'removed' as const })),
          ...Object.entries(publishedLayoutsOf(layoutApplyTestTransport.mainModel!))
            .filter(([key]) => !(key in before))
            .map(([key, layout]) => ({ key, change: 'layout' as const, layout }))
        ]
      })
      await main.settle()
      await reply()
    }

    const expectTabsMatchMain = (): void => {
      const { unifiedTabsByWorktree, openFiles } = useAppStore.getState()
      const fileIds = new Set(openFiles.map((file) => file.id))
      for (const [key, workspace] of Object.entries(
        layoutApplyTestTransport.mainModel!.workspaces
      )) {
        const shown = (unifiedTabsByWorktree[key] ?? []).map((tab) => tab.entityId)
        expect(shown).toEqual(workspace.tabs.map((tab) => tab.entityId))
        expect(shown.filter((id) => !fileIds.has(id))).toEqual([])
      }
    }

    for (const replyFirst of [false, true]) {
      const order = replyFirst ? 'the reply before the frame' : 'the frame before the reply'

      it(`keeps the latest edits of two workspaces that share a path, with ${order}`, async () => {
        open('/old/a.txt', OLD)
        open('/old/a.txt', OLD + EXTRA)
        open('/elsewhere/b.txt', OLD)
        open('/elsewhere/b.txt', OLD + EXTRA)
        await relocate(['', EXTRA], replyFirst)
        expect(drafts()).toEqual([
          [NEW, '/elsewhere/b.txt', `typed ${OLD}`],
          [NEW, '/new/a.txt', `typed ${OLD}`],
          [NEW + EXTRA, '/elsewhere/b.txt', `typed ${OLD}${EXTRA}`],
          [NEW + EXTRA, '/new/a.txt', `typed ${OLD}${EXTRA}`]
        ])
        expectTabsMatchMain()
      })

      it(`never merges with another project's draft at the new path, with ${order}`, async () => {
        open('/old/a.txt', OLD)
        open('/new/a.txt', 'other::/other')
        await relocate([''], replyFirst)
        const expected = [
          ['other::/other', '/new/a.txt', 'typed other::/other'],
          [NEW, '/new/a.txt', `typed ${OLD}`]
        ]
        expect(drafts()).toEqual(expected)
        expectTabsMatchMain()
        const restarted = buildHydratedEditorSessionState(
          buildWorkspaceSessionPayload(useAppStore.getState()),
          new Set([NEW, 'other::/other']),
          null
        )
        expect(drafts(restarted.state)).toEqual(expected)
      })
    }

    for (const shownInOwner of [false, true]) {
      const where = shownInOwner ? 'also' : 'only'
      it(`keeps the edit of a file that is ${where} open in another workspace`, async () => {
        const PARENT = 'folder:parent'
        open('/old/kept.txt', OLD)
        open('/old/a.txt', OLD, false, PARENT)
        if (shownInOwner) {
          open('/old/a.txt', OLD)
        }
        useAppStore.setState({
          repos: [
            {
              id: 'repo',
              path: '/old',
              kind: 'folder',
              displayName: 'p',
              badgeColor: '',
              addedAt: 1
            }
          ]
        })
        await main.settle()
        const { workspaces } = layoutApplyTestTransport.mainModel!
        const ownerTabs = new Set(workspaces[OLD]!.tabs.map((tab) => tab.id))
        const saved = buildWorkspaceSessionPayload(useAppStore.getState())
        const session = migrateWorkspaceSessionWorktreeIdentity(
          {
            ...saved,
            unifiedTabs: { [OLD]: saved.unifiedTabs![OLD]!.filter((tab) => ownerTabs.has(tab.id)) },
            openFilesByWorktree: {
              [OLD]: saved.openFilesByWorktree![OLD]!.filter(
                (f) => f.relativePath !== 'a.txt' || shownInOwner
              )
            }
          },
          OLD,
          NEW,
          { moveFolderPaths: true }
        )!
        const model = loadMainLayoutModel('local', session)
        const parent = workspaces[PARENT]!
        const [placed] = parent.tabs
        const { view, file } = parent.editorViews![placed!.id]!
        model.workspaces[PARENT] = {
          ...parent,
          tabs: [{ ...placed!, entityId: 'editor:repo%3A%3A%2Fnew:local:%2Fnew%2Fa.txt' }],
          editorViews: {
            [placed!.id]: { view, file: { ...file, worktreeId: NEW, filePath: '/new/a.txt' } }
          }
        }
        layoutApplyTestTransport.useMainModel(model)
        layoutApplyTestTransport.answerWith({ refuse: 'tab_exists' })
        type(() => 'typed')
        migrateWorktreeIdentityWithOpenEditors(
          { oldWorktreeId: OLD, newWorktreeId: NEW },
          undefined
        )
        layoutApplyTestTransport.emitFrame({
          type: 'records',
          epoch: 'relocation',
          seq: 1,
          workspaces: [
            { key: OLD, change: 'removed' },
            ...Object.entries(publishedLayoutsOf(layoutApplyTestTransport.mainModel!)).map(
              ([key, layout]) => ({ key, change: 'layout' as const, layout })
            )
          ]
        })
        await main.settle()
        expect(drafts()).toEqual([
          [NEW, '/new/a.txt', 'typed'],
          [NEW, '/new/kept.txt', 'typed']
        ])
        expect(useAppStore.getState().unifiedTabsByWorktree[PARENT]).toHaveLength(1)
        expectTabsMatchMain()
      })
    }

    it('keeps one buffer for a file two workspaces share', async () => {
      const ids = [OLD, OLD + EXTRA, NEW, NEW + EXTRA]
      useAppStore.setState({
        worktreesByRepo: {
          repo: ids.map((id) =>
            makeWorktree({ id, repoId: 'repo', path: id.slice(6, 10), hostId: 'local' })
          )
        }
      })
      open('/old/a.txt', OLD)
      open('/old/a.txt', OLD + EXTRA)
      await relocate(['', EXTRA], false)
      useAppStore.getState().setEditorDraft(useAppStore.getState().openFiles[0].id, 'after')
      expect(drafts()).toEqual([
        [NEW, '/new/a.txt', 'after'],
        [NEW + EXTRA, '/new/a.txt', 'after']
      ])
    })

    it('drops a disk conflict found at the old path only when the new path can be checked', async () => {
      open('/old/a.txt', OLD)
      open('/old/b.txt', OLD)
      const [a, b] = useAppStore.getState().openFiles
      useAppStore.getState().setLastKnownDiskSignature(a.id, 'disk')
      useAppStore.getState().setExternalMutation(a.id, 'changed')
      useAppStore.getState().setExternalMutation(b.id, 'changed')
      await relocate([''], false)
      expect(
        useAppStore.getState().openFiles.map((file) => [file.filePath, file.externalMutation])
      ).toEqual([
        ['/new/a.txt', undefined],
        ['/new/b.txt', 'changed']
      ])
    })

    it('keeps the latest edit of a file that also has an open diff', async () => {
      open('/old/a.txt', OLD)
      useAppStore.getState().openDiff(OLD, '/old/a.txt', 'a.txt', 'plaintext', false)
      await relocate([''], false)
      expect(drafts()).toEqual([[NEW, '/new/a.txt', `typed ${OLD}`]])
      const diff = useAppStore.getState().openFiles.find((file) => file.mode === 'diff')
      expect(diff).toMatchObject({ filePath: '/new/a.txt', worktreeId: NEW })
      expectTabsMatchMain()
    })
  })
})
