import type * as RuntimeRpcCallModule from '../../../../runtime/rpc/calls/runtime-rpc-call'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { makeWorktree } from '../../../slices/worktrees/worktree.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '../../../slices/tabs/tabs-drawn-from-main.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { isDrawnTabHeld } from '@/runtime/workspace-layout/intents/layout-owner-drawn-tab-holds'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { LayoutApplyReply } from '../../../../../../shared/workspace-layout/workspace-layout-command-types'

const serverRpc = vi.hoisted(() => {
  const calls: { target: unknown; method: string; params: unknown }[] = []
  const pending: ((reply: LayoutApplyReply) => void)[] = []
  return { calls, pending, holdNext: false }
})

vi.mock('../../../../runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi
      .fn()
      .mockImplementation(async (target: unknown, method: string, params?: unknown) => {
        serverRpc.calls.push({ target, method, params })
        if (serverRpc.holdNext) {
          return await new Promise<LayoutApplyReply>((resolve) => {
            serverRpc.pending.push(resolve)
          })
        }
        return { ok: true }
      })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('../../../testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})
vi.stubGlobal('window', { api: { worktrees: { updateMeta: vi.fn() }, ui: { set: vi.fn() } } })

const REPO = 'repo-1'
const WT = `${REPO}::/work/feature`
const ENV_ID = 'env-1'
const REMOTE_WT = `${REPO}::/remote/feature`

const repoBase: Repo = {
  id: REPO,
  path: '/work/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

let main: TabsDrawnFromMain | undefined
let unregisterServerRoute: (() => void) | undefined

afterEach(() => {
  unregisterServerRoute?.()
  unregisterServerRoute = undefined
  main?.close()
  main = undefined
  for (const resolve of serverRpc.pending.splice(0)) {
    resolve({ ok: true, result: {} })
  }
  serverRpc.calls.length = 0
  serverRpc.holdNext = false
})

const { useAppStore: store } = await import('@/store/index')

async function localWorkspaceWithTabs() {
  store.setState(store.getInitialState(), true)
  const termTabId = 'term-1'
  const groupId = 'group-1'
  store.setState({
    activeWorktreeId: WT,
    repos: [{ ...repoBase, executionHostId: 'local' }],
    worktreesByRepo: {
      [REPO]: [makeWorktree({ id: WT, repoId: REPO, path: '/work/feature', hostId: 'local' })]
    },
    tabsByWorktree: {
      [WT]: [
        {
          id: termTabId,
          ptyId: null,
          worktreeId: WT,
          title: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    unifiedTabsByWorktree: {
      [WT]: [
        {
          id: termTabId,
          entityId: termTabId,
          groupId,
          worktreeId: WT,
          contentType: 'terminal',
          label: 'Terminal 1',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    groupsByWorktree: {
      [WT]: [{ id: groupId, worktreeId: WT, activeTabId: termTabId, tabOrder: [termTabId] }]
    },
    layoutByWorktree: {
      [WT]: { type: 'leaf', groupId }
    },
    activeGroupIdByWorktree: { [WT]: groupId },
    activeTabIdByWorktree: { [WT]: termTabId }
  })
  main = await drawTabsFromMain(store)
  // Open an editor tab through main so the group has two tabs for pin-order checks.
  store.getState().openFile({
    filePath: '/work/feature/a.ts',
    relativePath: 'a.ts',
    worktreeId: WT,
    language: 'typescript',
    mode: 'edit'
  })
  await main.settle()
  const tabs = store.getState().unifiedTabsByWorktree[WT] ?? []
  const editorTab = tabs.find((tab) => tab.contentType === 'editor')
  expect(editorTab).toBeDefined()
  return { termTabId, editorTabId: editorTab!.id }
}

it('rename waits for main’s frame with no hold, draws on ok, and stays unchanged on refusal', async () => {
  const { termTabId } = await localWorkspaceWithTabs()
  layoutApplyTestTransport.answerWith('pending')

  store.getState().setTabCustomTitle(termTabId, 'Build', { recordInteraction: false })

  // Main-first: no local mutation or held-tab lock before main's frame arrives.
  expect(
    (store.getState().tabsByWorktree[WT] ?? []).find((t) => t.id === termTabId)?.customTitle ?? null
  ).toBeNull()
  expect(
    (store.getState().unifiedTabsByWorktree[WT] ?? []).find((t) => t.id === termTabId)
      ?.customLabel ?? null
  ).toBeNull()
  expect(isDrawnTabHeld(WT, termTabId)).toBe(false)
  expect(layoutApplyTestTransport.pendingCount).toBe(1)
  expect(layoutApplyTestTransport.sentOfType('renameTab')).toMatchObject([
    { type: 'renameTab', tabId: termTabId, kind: 'custom', title: 'Build' }
  ])
  // An applied title renames no agent session.
  expect(layoutApplyTestTransport.sentOfType('renameTab')[0]).not.toHaveProperty('userRename')

  layoutApplyTestTransport.answerPending({ ok: false, code: 'tab_not_found' })
  await main!.settle()

  expect(
    (store.getState().tabsByWorktree[WT] ?? []).find((t) => t.id === termTabId)?.customTitle ?? null
  ).toBeNull()
  expect(
    (store.getState().unifiedTabsByWorktree[WT] ?? []).find((t) => t.id === termTabId)
      ?.customLabel ?? null
  ).toBeNull()

  store.getState().setTabCustomTitle(termTabId, 'Build', { recordInteraction: false })
  expect(isDrawnTabHeld(WT, termTabId)).toBe(false)
  layoutApplyTestTransport.answerWith('apply')
  layoutApplyTestTransport.answerPending()
  await main!.settle()

  expect(
    (store.getState().tabsByWorktree[WT] ?? []).find((t) => t.id === termTabId)?.customTitle
  ).toBe('Build')
  expect(
    (store.getState().unifiedTabsByWorktree[WT] ?? []).find((t) => t.id === termTabId)?.customLabel
  ).toBe('Build')
})

it('marks a name the user changed as a user rename, but not the same name committed again', async () => {
  const { termTabId } = await localWorkspaceWithTabs()
  layoutApplyTestTransport.answerWith('apply')

  store.getState().setTabCustomTitle(termTabId, 'Build')
  await main!.settle()
  store.getState().setTabCustomTitle(termTabId, 'Build')
  await main!.settle()

  expect(
    layoutApplyTestTransport
      .sentOfType('renameTab')
      .map((command) => ('userRename' in command ? command.userRename : undefined))
  ).toEqual([true, undefined])
})

it('marks a rename back to the shown name while a newer rename awaits its frame', async () => {
  const { termTabId } = await localWorkspaceWithTabs()
  layoutApplyTestTransport.answerWith('apply')
  store.getState().setTabCustomTitle(termTabId, 'A')
  await main!.settle()

  layoutApplyTestTransport.answerWith('pending')
  store.getState().setTabCustomTitle(termTabId, 'B')
  store.getState().setTabCustomTitle(termTabId, 'A')
  layoutApplyTestTransport.answerPending()
  await main!.settle()

  expect(
    layoutApplyTestTransport
      .sentOfType('renameTab')
      .map((command) => ('userRename' in command ? command.userRename : undefined))
  ).toEqual([true, true, true])
})

it('pin waits for main’s frame with no hold, draws on ok, and stays unchanged on refusal', async () => {
  const { termTabId, editorTabId } = await localWorkspaceWithTabs()
  expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([termTabId, editorTabId])

  layoutApplyTestTransport.answerWith('pending')
  store.getState().pinTab(editorTabId, { recordInteraction: false })

  // Main-first: no local pin, reorder, or held-tab lock before main's frame arrives.
  expect(
    (store.getState().unifiedTabsByWorktree[WT] ?? []).find((t) => t.id === editorTabId)?.isPinned
  ).not.toBe(true)
  expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([termTabId, editorTabId])
  expect(isDrawnTabHeld(WT, editorTabId)).toBe(false)
  expect(layoutApplyTestTransport.pendingCount).toBe(1)
  expect(layoutApplyTestTransport.sentOfType('setTabProps')).toMatchObject([
    { type: 'setTabProps', tabId: editorTabId, isPinned: true }
  ])

  layoutApplyTestTransport.answerPending({ ok: false, code: 'tab_not_found' })
  await main!.settle()

  expect(
    (store.getState().unifiedTabsByWorktree[WT] ?? []).find((t) => t.id === editorTabId)?.isPinned
  ).not.toBe(true)
  expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([termTabId, editorTabId])

  store.getState().pinTab(editorTabId, { recordInteraction: false })
  expect(isDrawnTabHeld(WT, editorTabId)).toBe(false)
  layoutApplyTestTransport.answerWith('apply')
  layoutApplyTestTransport.answerPending()
  await main!.settle()

  expect(
    (store.getState().unifiedTabsByWorktree[WT] ?? []).find((t) => t.id === editorTabId)?.isPinned
  ).toBe(true)
  expect(store.getState().groupsByWorktree[WT]?.[0]?.tabOrder).toEqual([editorTabId, termTabId])
})

it('server-routed preview pin waits for the server frame without local draw or hold', async () => {
  store.setState(store.getInitialState(), true)
  const tabId = 'remote-preview-tab'
  const groupId = 'remote-group-1'
  store.setState({
    activeWorktreeId: REMOTE_WT,
    repos: [{ ...repoBase, executionHostId: `runtime:${ENV_ID}` }],
    worktreesByRepo: {
      [REPO]: [
        makeWorktree({
          id: REMOTE_WT,
          repoId: REPO,
          path: '/remote/feature',
          hostId: `runtime:${ENV_ID}`,
          runtimeOwnerEnvironmentId: ENV_ID
        })
      ]
    },
    unifiedTabsByWorktree: {
      [REMOTE_WT]: [
        {
          id: tabId,
          entityId: 'file-1',
          groupId,
          worktreeId: REMOTE_WT,
          contentType: 'editor',
          label: 'a.ts',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          isPreview: true
        }
      ]
    },
    groupsByWorktree: {
      [REMOTE_WT]: [{ id: groupId, worktreeId: REMOTE_WT, activeTabId: tabId, tabOrder: [tabId] }]
    }
  })

  const redraw = vi.fn()
  serverRpc.holdNext = true
  unregisterServerRoute = provideServerLayoutApplyRoutes(ENV_ID, (worktreeId) =>
    worktreeId === REMOTE_WT
      ? {
          environmentId: ENV_ID,
          serverTabId: (desktopTabId) => desktopTabId,
          desktopTabId: (serverTabId) => serverTabId,
          redraw
        }
      : null
  )

  store.getState().pinTab(tabId, { recordInteraction: false })

  const drawn = (store.getState().unifiedTabsByWorktree[REMOTE_WT] ?? []).find(
    (t) => t.id === tabId
  )
  expect(drawn?.isPinned).not.toBe(true)
  expect(drawn?.isPreview).toBe(true)
  expect(isDrawnTabHeld(REMOTE_WT, tabId)).toBe(false)
  expect(serverRpc.calls).toMatchObject([
    {
      target: { kind: 'environment', environmentId: ENV_ID },
      method: 'layout.apply',
      params: { command: { type: 'setTabProps', tabId, isPinned: true } }
    }
  ])

  serverRpc.pending.shift()!({ ok: false, code: 'tab_not_found' })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()

  const afterRefusal = (store.getState().unifiedTabsByWorktree[REMOTE_WT] ?? []).find(
    (t) => t.id === tabId
  )
  expect(afterRefusal?.isPinned).not.toBe(true)
  expect(afterRefusal?.isPreview).toBe(true)
  expect(redraw).toHaveBeenCalledTimes(1)
})
