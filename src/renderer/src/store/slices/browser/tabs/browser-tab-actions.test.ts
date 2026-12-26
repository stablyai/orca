import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { RuntimeHostStatusSnapshot } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { CreateWebRuntimeSessionBrowserTabArgs } from '@/runtime/browser/creation/web-runtime-browser-creation-context'
import { registerPairedBrowserTabCreator } from './paired-browser-tab-creator'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const environmentId = 'recruitment-server'
const worktreeId = 'folder:recruitment'
const pairedReply = createCompatibleRuntimeStatusResponse()
const localReply = {
  ...pairedReply,
  result: { ...pairedReply.result, capabilities: [] }
}
const failedSnapshot: RuntimeHostStatusSnapshot = {
  environmentId,
  pairingRevision: 3,
  sequence: 1,
  checkedAt: 1,
  status: null,
  verification: 'unavailable',
  transport: 'unknown'
}

type Reply = typeof pairedReply

function stubHostAnswer(reply: Reply | null): () => void {
  let answer!: () => void
  const gate = new Promise<void>((resolve) => {
    answer = resolve
  })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        getStatus: async () => {
          await gate
          return reply ?? pairedReply
        },
        getStatusSnapshots: async () => [
          reply
            ? {
                ...failedSnapshot,
                sequence: 2,
                verification: 'verified',
                transport: 'ready',
                status: reply.result
              }
            : failedSnapshot
        ]
      }
    }
  })
  return answer
}

function seedWorkspaceWithTwoTerminals(): { groupId: string; first: string; second: string } {
  const store = useAppStore.getState()
  const first = store.createUnifiedTab(worktreeId, 'terminal', { activate: true })
  const second = store.createUnifiedTab(worktreeId, 'terminal', { activate: true })
  useAppStore.setState({ activeWorktreeId: worktreeId })
  return { groupId: first.groupId, first: first.id, second: second.id }
}

const visibleTabId = (): string | null =>
  useAppStore.getState().groupsByWorktree[worktreeId]?.[0]?.activeTabId ?? null

const browserUnifiedTabId = (): string | undefined =>
  useAppStore
    .getState()
    .unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.contentType === 'browser')?.id

function setGroupActiveTab(tabId: string | null): void {
  useAppStore.setState((state) => ({
    groupsByWorktree: {
      ...state.groupsByWorktree,
      [worktreeId]: state.groupsByWorktree[worktreeId]!.map((group) => ({
        ...group,
        activeTabId: tabId
      }))
    }
  }))
}

function renameTab(from: string, to: string): void {
  const rename = (id: string): string => (id === from ? to : id)
  useAppStore.setState((state) => ({
    unifiedTabsByWorktree: {
      ...state.unifiedTabsByWorktree,
      [worktreeId]: state.unifiedTabsByWorktree[worktreeId]!.map((tab) => ({
        ...tab,
        id: rename(tab.id)
      }))
    },
    groupsByWorktree: {
      ...state.groupsByWorktree,
      [worktreeId]: state.groupsByWorktree[worktreeId]!.map((group) => ({
        ...group,
        activeTabId: group.activeTabId && rename(group.activeTabId),
        tabOrder: group.tabOrder.map(rename),
        recentTabIds: group.recentTabIds?.map(rename)
      }))
    }
  }))
}

let pairedCreations: CreateWebRuntimeSessionBrowserTabArgs[] = []

beforeEach(() => {
  pairedCreations = []
  vi.mocked(toast.error).mockClear()
  registerPairedBrowserTabCreator(async (args) => {
    pairedCreations.push(args)
    return true
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'recruitment', executionHostId: 'runtime:recruitment-server' })
    ]
  })
  useAppStore
    .getState()
    .setRuntimeEnvironments([publicRuntimeEnvironment({ id: environmentId, pairingRevision: 3 })])
  useAppStore.getState().applyRuntimeHostStatusSnapshot(failedSnapshot)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('opening a browser tab while the host status is verified', () => {
  it('keeps the visible tab when the user picks another tab of the workspace meanwhile (paired)', async () => {
    const { groupId, first } = seedWorkspaceWithTwoTerminals()
    const answerHost = stubHostAnswer(pairedReply)

    const opening = useAppStore.getState().openNewBrowserTabInActiveWorkspace(groupId)
    useAppStore.getState().activateTab(first)
    answerHost()
    await opening

    expect(pairedCreations).toHaveLength(1)
    expect(pairedCreations[0]).toMatchObject({ focusOnCreate: false, selectWorktree: false })
  })

  it('keeps the visible tab when the user picks another tab of the workspace meanwhile (local)', async () => {
    const { groupId, first } = seedWorkspaceWithTwoTerminals()
    const answerHost = stubHostAnswer(localReply)

    const opening = useAppStore.getState().openNewBrowserTabInActiveWorkspace(groupId)
    useAppStore.getState().activateTab(first)
    answerHost()
    await opening

    expect(useAppStore.getState().browserTabsByWorktree[worktreeId]).toHaveLength(1)
    expect(visibleTabId()).toBe(first)
    expect(useAppStore.getState().pendingAddressBarFocusByTabId).toEqual({})
  })

  it('opens in front when the host snapshot fills the unknown active tab meanwhile (local)', async () => {
    const { groupId, second } = seedWorkspaceWithTwoTerminals()
    setGroupActiveTab(null)
    const answerHost = stubHostAnswer(localReply)

    const opening = useAppStore.getState().openNewBrowserTabInActiveWorkspace(groupId)
    setGroupActiveTab(second)
    answerHost()
    await opening

    expect(visibleTabId()).toBe(browserUnifiedTabId())
  })

  it('opens in front when the host snapshot replaces the visible tab meanwhile (local)', async () => {
    const { groupId, second } = seedWorkspaceWithTwoTerminals()
    const answerHost = stubHostAnswer(localReply)

    const opening = useAppStore.getState().openNewBrowserTabInActiveWorkspace(groupId)
    renameTab(second, 'host-terminal')
    answerHost()
    await opening

    expect(visibleTabId()).toBe(browserUnifiedTabId())
    expect(Object.keys(useAppStore.getState().pendingAddressBarFocusByTabId)).not.toEqual([])
  })

  it('opens the tab in front when the selection did not move (local)', async () => {
    const { groupId } = seedWorkspaceWithTwoTerminals()
    const answerHost = stubHostAnswer(localReply)

    const opening = useAppStore.getState().openNewBrowserTabInActiveWorkspace(groupId)
    answerHost()
    await opening

    const [created] = useAppStore.getState().browserTabsByWorktree[worktreeId]!
    expect(useAppStore.getState().activeBrowserTabIdByWorktree[worktreeId]).toBe(created.id)
    expect(useAppStore.getState().pendingAddressBarFocusByTabId[created.id]).toBe(true)
  })

  it('keeps the visible tab for a profile tab when the user picks another tab meanwhile (local)', async () => {
    const { first } = seedWorkspaceWithTwoTerminals()
    const answerHost = stubHostAnswer(localReply)

    const opening = useAppStore
      .getState()
      .openBrowserProfileTabInActiveWorkspace('https://a.test', null)
    useAppStore.getState().activateTab(first)
    answerHost()

    await expect(opening).resolves.toBe(true)
    expect(useAppStore.getState().browserTabsByWorktree[worktreeId]).toHaveLength(1)
    expect(visibleTabId()).toBe(first)
  })

  it('keeps the visible tab for a profile tab when the user picks another tab meanwhile (paired)', async () => {
    const { first } = seedWorkspaceWithTwoTerminals()
    const answerHost = stubHostAnswer(pairedReply)

    const opening = useAppStore
      .getState()
      .openBrowserProfileTabInActiveWorkspace('https://a.test', null)
    useAppStore.getState().activateTab(first)
    answerHost()

    await expect(opening).resolves.toBe(true)
    expect(pairedCreations[0]).toMatchObject({ focusOnCreate: false, selectWorktree: false })
  })
})

describe('opening a profile tab on a host that cannot be verified', () => {
  it('returns false and tells the user the host is unreachable', async () => {
    seedWorkspaceWithTwoTerminals()
    const answerHost = stubHostAnswer(null)

    const opening = useAppStore
      .getState()
      .openBrowserProfileTabInActiveWorkspace('https://a.test', null)
    answerHost()

    await expect(opening).resolves.toBe(false)
    expect(toast.error).toHaveBeenCalledWith('Orca isn’t reachable on this host')
    expect(pairedCreations).toEqual([])
  })
})
