import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  makeSnapshot,
  makeState,
  resetWebSessionTabsSyncTestState
} from '../../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import {
  localStructuredSessionEpochHistoryByWorktree,
  localStructuredSessionVersionByWorktree
} from '../../local-structured-session-tabs-sync/inventory-generation-fence'
import { applyLocalStructuredSessionTabSnapshots } from '../../local-structured-session-tabs-sync/snapshot-apply'
import { beginStructuredAgentSessionTabClose } from './structured-agent-session-tab-retirement'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { useAppStore } from '@/store'
import { useRunningTerminalCloseConfirmStore as running } from '@/store/slices/tabs/closing/running-terminal-close-confirm'
import {
  retireStructuredAgentSessionTab,
  settledStructuredAgentSessionTabRetirement
} from './structured-agent-session-host-tab-retirement'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'

vi.mock('@/runtime/web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
  refreshWebRuntimeSessionTabsSnapshot: async () => {}
}))

const WORKTREE_ID = 'repo-1::/tmp/wt-1'
const REOPENED_TAB_ID = 'agent-chat-tab-v1-0b6f3c1e-reopened'

function reopenedChatSnapshot(snapshotVersion: number): RuntimeMobileSessionTabsResult {
  return makeSnapshot(
    [
      {
        type: 'agent-session',
        id: REOPENED_TAB_ID,
        sessionId: 'S',
        agent: 'claude',
        title: 'Automation run',
        isActive: false
      }
    ],
    {
      worktree: WORKTREE_ID,
      publicationEpoch: 'structured:1',
      snapshotVersion,
      activeGroupId: 'host-group',
      activeTabId: null,
      activeTabType: null,
      tabGroups: [{ id: 'host-group', activeTabId: null, tabOrder: [REOPENED_TAB_ID] }]
    }
  )
}

function hostTabsWith(tabId: string, pinned: boolean, onProbe?: () => void) {
  const tabs = new Set([tabId])
  const call = async ({
    method,
    params
  }: {
    method: string
    params?: { tabId: string; force?: boolean }
  }) => {
    if (method === 'status.get') {
      onProbe?.()
      return createCompatibleRuntimeStatusResponse()
    }
    if (method === 'layout.apply') {
      return { id: method, ok: true, result: { ok: false, code: 'host_not_owned' } }
    }
    if (method === 'session.tabs.close' && params && (!pinned || params.force)) {
      tabs.delete(params.tabId)
    }
    return { id: method, ok: true, result: { refused: tabs.size > 0 } }
  }
  vi.stubGlobal('window', { api: { runtimeEnvironments: { call }, runtime: { call } } })
  return tabs
}

function reset(): void {
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  localStructuredSessionEpochHistoryByWorktree.clear()
  running.getState().dismissRunningTerminalClose()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  replaceRuntimeEnvironmentRevisions([])
}

describe('beginStructuredAgentSessionTabClose', () => {
  beforeEach(reset)
  afterEach(reset)

  it('keeps a chat pinned during running-agent confirmation until its pin is confirmed', async () => {
    const target = { kind: 'environment', environmentId: 'running-host' } as const
    replaceRuntimeEnvironmentRevisions([{ id: target.environmentId, createdAt: 1 }])
    const tab = {
      id: 'tab',
      entityId: 'busy',
      contentType: 'agent-session',
      executionHostId: 'runtime:running-host',
      worktreeId: WORKTREE_ID,
      groupId: 'group',
      label: 'Chat',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    } as const
    const show = (isPinned: boolean) =>
      useAppStore.setState({
        unifiedTabsByWorktree: { [WORKTREE_ID]: [{ ...tab, isPinned }] }
      })
    const hostTabs = hostTabsWith('agent-session:busy', true)
    const close = () =>
      dispatchWorkspaceTabCommand({
        type: 'close',
        target: { kind: 'tab', worktreeId: WORKTREE_ID, tabId: tab.id }
      })
    const confirmRunning = async (pinWhileWaiting: boolean) => {
      await vi.waitFor(() =>
        expect(running.getState().runningTerminalCloseConfirm?.chat?.tabId).toBe('tab')
      )
      if (pinWhileWaiting) {
        show(true)
      }
      running.getState().confirmRunningTerminalClose()
      await settledStructuredAgentSessionTabRetirement(target, WORKTREE_ID, 'busy')
    }
    show(false)
    close()
    await confirmRunning(true)
    expect([...hostTabs]).toEqual(['agent-session:busy'])

    show(true)
    close()
    useAppStore.getState().confirmPinnedTabClose()
    await confirmRunning(false)
    expect(hostTabs.size).toBe(0)
  })

  it('does not close a replacement host’s chat when pairing changes during the pin capability probe', async () => {
    const target = { kind: 'environment', environmentId: 'chat-host' } as const
    const pair = (pairingRevision: number) =>
      replaceRuntimeEnvironmentRevisions([
        { id: target.environmentId, createdAt: 1, pairingRevision }
      ])
    pair(1)
    const tabs = hostTabsWith('agent-session:S', true, () => pair(2))
    const errors: unknown[] = []
    const close = () =>
      retireStructuredAgentSessionTab({
        target,
        worktreeId: WORKTREE_ID,
        sessionId: 'S',
        force: true,
        onError: (error) => errors.push(error)
      })
    expect(await close()).toBe(false)
    expect(errors[0]).toMatchObject({ message: expect.stringContaining('pairing changed') })
    expect([...tabs]).toEqual(['agent-session:S'])
    expect(await close()).toBe(true)
    expect(tabs.size).toBe(0)
  })

  it('closes the host row a reopened local chat tab mirrors, and a pre-close frame cannot bring it back', async () => {
    const mirrored = applyLocalStructuredSessionTabSnapshots(
      makeState({ activeWorktreeId: WORKTREE_ID }),
      [reopenedChatSnapshot(1)],
      undefined,
      1
    )
    const localTabId = mirrored.unifiedTabsByWorktree[WORKTREE_ID]?.[0]?.id
    expect(localTabId).toBe('structured-agent-session-S')
    const hostTabs = hostTabsWith(REOPENED_TAB_ID, false)

    beginStructuredAgentSessionTabClose({
      target: { kind: 'local' },
      worktreeId: WORKTREE_ID,
      sessionId: 'S',
      tabId: localTabId,
      provisional: false,
      layoutOwner: {
        unifiedTabsByWorktree: mirrored.unifiedTabsByWorktree,
        groupsByWorktree: mirrored.groupsByWorktree,
        reorderUnifiedTabs: vi.fn()
      }
    })

    await settledStructuredAgentSessionTabRetirement({ kind: 'local' }, WORKTREE_ID, 'S')
    expect(hostTabs.size).toBe(0)

    const closedLocally = {
      ...mirrored,
      unifiedTabsByWorktree: { ...mirrored.unifiedTabsByWorktree, [WORKTREE_ID]: [] }
    }
    const afterStaleFrame = applyLocalStructuredSessionTabSnapshots(
      closedLocally,
      [reopenedChatSnapshot(2)],
      undefined,
      2
    )
    expect(afterStaleFrame.unifiedTabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })
})
