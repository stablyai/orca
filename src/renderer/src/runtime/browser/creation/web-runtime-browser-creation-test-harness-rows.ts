// Row helpers for the creation and close-intent suites. Rows live in the
// real app store; this module holds no vi.mock calls so the store identity
// stays unified with the importing test file.
import type {
  CreateWebRuntimeSessionBrowserTabArgs,
  WebRuntimeBrowserCreationFailureInfo
} from './web-runtime-browser-creation-context'
import { markHydratedBrowserPageHandles } from '@/store/slices/browser/hosts/browser-initialization-presentation-ownership'
import type { RemoteBrowserPageHandle } from '@/store/slices/browser/browser-slice-contract'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { RuntimeBrowserPlacement } from '../../../../../shared/browser/client-hosting/runtime-browser-placement'
import { useAppStore } from '@/store/index'
import { findWorkspace } from '@/store/slices/browser/pages/browser-page-records'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import { closeWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-close'
import { createWebRuntimeSessionBrowserTabOnHost } from './web-runtime-browser-creation'
import { H, type RpcArgs } from './web-runtime-browser-creation-test-harness-transport'
import type { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'

export type Handle = RemoteBrowserPageHandle
export type CatalogRow = ReturnType<typeof publicRuntimeEnvironment>
export const makeWorkspaceRow = (workspaceId: string, worktreeId: string): BrowserWorkspace => ({
  id: workspaceId,
  worktreeId,
  url: 'about:blank',
  title: workspaceId,
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 1
})

function makePageRow(pageId: string, workspaceId: string, worktreeId: string): BrowserPage {
  return {
    id: pageId,
    workspaceId,
    worktreeId,
    url: 'about:blank',
    title: '',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
}

function makeTabRow(workspaceId: string, worktreeId: string, groupId: string): Tab {
  return {
    id: `tab-${workspaceId}`,
    entityId: workspaceId,
    groupId,
    worktreeId,
    contentType: 'browser',
    label: workspaceId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
}

/** A host-published row with no provisional history (snapshot adoption). */
export function addRow(args: {
  worktreeId: string
  workspaceId: string
  pageId: string
  handle: Handle
  groupId?: string
}): void {
  const groupId = args.groupId ?? 'g1'
  useAppStore.setState((state) => ({
    browserTabsByWorktree: {
      ...state.browserTabsByWorktree,
      [args.worktreeId]: [
        ...(state.browserTabsByWorktree[args.worktreeId] ?? []).filter(
          (tab) => tab.id !== args.workspaceId
        ),
        makeWorkspaceRow(args.workspaceId, args.worktreeId)
      ]
    },
    browserPagesByWorkspace: {
      ...state.browserPagesByWorkspace,
      [args.workspaceId]: [makePageRow(args.pageId, args.workspaceId, args.worktreeId)]
    },
    // Written through the hydration tag like seedStore: synthetic rows enter
    // the ownership-tracked map without a live adoption write.
    remoteBrowserPageHandlesByPageId: markHydratedBrowserPageHandles({
      ...state.remoteBrowserPageHandlesByPageId,
      [args.pageId]: { ...args.handle }
    }),
    unifiedTabsByWorktree: {
      ...state.unifiedTabsByWorktree,
      [args.worktreeId]: [
        ...(state.unifiedTabsByWorktree[args.worktreeId] ?? []).filter(
          (tab) => tab.entityId !== args.workspaceId
        ),
        makeTabRow(args.workspaceId, args.worktreeId, groupId)
      ]
    }
  }))
}

export function stagedWorkspaceFor(provisionalPageId: string): string | undefined {
  const state = useAppStore.getState()
  for (const [workspaceId, pages] of Object.entries(state.browserPagesByWorkspace)) {
    for (const page of pages ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      if (handle?.staged === true && handle.remotePageId === provisionalPageId) {
        return workspaceId
      }
    }
  }
  return undefined
}

/** Host snapshot adoption mid-create: this create's staged row replaced by the host's own row. */
export function adoptInto(args: {
  provisionalPageId: string
  remotePageId: string
  environmentId?: string
  worktreeId?: string
  placement?: RuntimeBrowserPlacement
}): void {
  const staged = stagedWorkspaceFor(args.provisionalPageId)
  if (staged) {
    removeWorkspace(staged)
  }
  const worktreeId = args.worktreeId ?? 'wt-1'
  addRow({
    worktreeId,
    workspaceId: `ws-${args.remotePageId}`,
    pageId: `page-${args.remotePageId}`,
    handle: {
      environmentId: args.environmentId ?? 'env-1',
      remotePageId: args.remotePageId,
      placement: args.placement
    }
  })
}

export function userCloseStaged(provisionalPageId: string): void {
  const workspaceId = stagedWorkspaceFor(provisionalPageId)
  if (!workspaceId) {
    throw new Error(`no staged workspace for ${provisionalPageId}`)
  }
  const state = useAppStore.getState()
  const found = findWorkspace(state.browserTabsByWorktree, workspaceId)
  if (!found) {
    throw new Error(`no worktree for staged workspace ${workspaceId}`)
  }
  const tabId = state.unifiedTabsByWorktree[found.worktreeId]?.find(
    (tab) => tab.entityId === workspaceId
  )?.id
  closeWorkspaceBrowserTab(found.worktreeId, workspaceId, tabId)
}

export function removeWorkspace(workspaceId: string): void {
  const state = useAppStore.getState()
  // The owning worktree is indexed on the workspace's own pages; only fall
  // back to the worktree list when the workspace has no page row left.
  const worktreeId = state.browserPagesByWorkspace[workspaceId]?.[0]?.worktreeId
  const worktreeIds =
    worktreeId === undefined ? ownWorkspaceKeys(state.browserTabsByWorktree) : [worktreeId]
  useAppStore.setState((current) => {
    const browserTabsByWorktree = { ...current.browserTabsByWorktree }
    const unifiedTabsByWorktree = { ...current.unifiedTabsByWorktree }
    for (const id of worktreeIds) {
      browserTabsByWorktree[id] = (browserTabsByWorktree[id] ?? []).filter(
        (tab) => tab.id !== workspaceId
      )
      unifiedTabsByWorktree[id] = (unifiedTabsByWorktree[id] ?? []).filter(
        (tab) => tab.entityId !== workspaceId
      )
    }
    const removedPageIds = new Set(
      (current.browserPagesByWorkspace[workspaceId] ?? []).map((page) => page.id)
    )
    const remoteBrowserPageHandlesByPageId = markHydratedBrowserPageHandles({
      ...current.remoteBrowserPageHandlesByPageId
    })
    for (const pageId of removedPageIds) {
      delete remoteBrowserPageHandlesByPageId[pageId]
    }
    const browserPagesByWorkspace = { ...current.browserPagesByWorkspace }
    delete browserPagesByWorkspace[workspaceId]
    return {
      browserTabsByWorktree,
      unifiedTabsByWorktree,
      remoteBrowserPageHandlesByPageId,
      browserPagesByWorkspace
    }
  })
}

/** Simulate the host snapshot following a tabClose: the closed page's row disappears. */
export function removeAdoptedRowForRemote(remotePageId: string): void {
  const state = useAppStore.getState()
  for (const [pageId, handle] of Object.entries(state.remoteBrowserPageHandlesByPageId)) {
    if (handle.remotePageId !== remotePageId) {
      continue
    }
    const workspaceId = Object.keys(state.browserPagesByWorkspace).find((candidate) =>
      (state.browserPagesByWorkspace[candidate] ?? []).some((page) => page.id === pageId)
    )
    if (workspaceId) {
      removeWorkspace(workspaceId)
    }
  }
}

export async function runCreate(
  overrides: Partial<CreateWebRuntimeSessionBrowserTabArgs> = {}
): Promise<{
  result: boolean | WebRuntimeBrowserCreationFailureInfo
  failures: WebRuntimeBrowserCreationFailureInfo[]
  materialized: string[]
}> {
  const failures: WebRuntimeBrowserCreationFailureInfo[] = []
  const materialized: string[] = []
  const result = await createWebRuntimeSessionBrowserTabOnHost(
    {
      worktreeId: 'wt-1',
      environmentId: 'env-1',
      placementPreference: 'server',
      focusOnCreate: false,
      selectWorktree: false,
      url: 'about:blank',
      onFailure: (info) => failures.push(info),
      onMaterialized: (remotePageId) => materialized.push(remotePageId),
      ...overrides
    },
    'env-1'
  )
  return { result, failures, materialized }
}

export const okCreate =
  (browserPageId: string) =>
  async (args: RpcArgs): Promise<unknown> => {
    if (args.method === 'browser.tabCreate') {
      if (args.params.page) {
        H.lastProvisional = args.params.page
      }
      return { ok: true, result: { browserPageId } }
    }
    if (args.method === 'browser.tabClose') {
      if (args.params.page) {
        removeAdoptedRowForRemote(args.params.page)
      }
      return { ok: true, result: { closed: true } }
    }
    if (args.method === 'browser.goto') {
      return { ok: true, result: {} }
    }
    throw new Error(`unexpected RPC ${args.method}`)
  }
