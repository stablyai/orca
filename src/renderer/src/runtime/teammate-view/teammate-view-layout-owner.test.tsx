// @vitest-environment happy-dom
// Verifies that when ORCA_LAYOUT_OWNER_IS_MAIN is enabled, owner layout actions on a viewed
// teammate workspace K go through local main's real `layout.apply` path with K's host tab/group
// IDs (never renderer-prefixed web-terminal IDs), while non-layout commands stay off layout.apply.
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { toWebTerminalSurfaceTabId } from '../../../../shared/workspace-layout/terminal-surface-id'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { LayoutApplyParams } from '../../../../shared/rpc-contract/workspace-layout/workspace-layout-params'
import { setLocalRuntimeCapabilitiesForTests } from '../hosts/capabilities/local-runtime-capabilities'
import { publishBots, setBotHostListing, stampBotHost } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { useTeammateViewMirror } from './teammate-view-mirror'
import { viewTeammateWorkspace } from './teammate-view-owner'
import {
  reorderTabInGroup,
  setGroupRatioThroughLayoutOwner
} from '@/runtime/workspace-layout/commands/tab-group-layout-owner-commands'
import { moveTabToNewPaneColumn } from '@/components/tab-bar/pane-actions/tab-move-to-pane-column'
import { sendLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-send'

const HOME = 'folder:home-1'
const VIEW = personWorkspaceKey({
  folderWorkspaceId: 'home-1',
  botId: 'bot-1',
  accountId: 'acct-a'
})
const PTY = `${VIEW}@@serve-1`

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies every Bot field read by teammate-view code.
const BOT: Bot = stampBotHost(LOCAL_EXECUTION_HOST_ID, {
  id: 'bot-1',
  name: 'Helper',
  hostId: LOCAL_EXECUTION_HOST_ID,
  folder: 'bot-1',
  folderWorkspaceId: 'home-1',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'owner-home-chat',
  createdAt: 1,
  updatedAt: 1,
  share: { people: [{ accountId: 'acct-a', name: 'Alice', email: 'alice@example.com' }] }
} as unknown as Bot)

const mateFrame = {
  worktree: HOME,
  publicationEpoch: 'renderer:epoch-1',
  snapshotVersion: 4,
  activeGroupId: 'host-g-1',
  activeTabId: 'mate-t1::leaf-1',
  activeTabType: 'terminal',
  tabGroups: [
    {
      id: 'host-g-1',
      activeTabId: 'mate-t1',
      tabOrder: ['mate-t1', 'mate-doc-1']
    }
  ],
  tabs: [
    {
      type: 'terminal',
      id: 'mate-t1::leaf-1',
      parentTabId: 'mate-t1',
      leafId: 'leaf-1',
      title: 'Mate Terminal',
      customTitle: null,
      ptyId: PTY,
      parentLayout: {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-1': PTY }
      },
      isActive: true,
      status: 'ready',
      terminal: 'term_handle-mate-1'
    },
    {
      type: 'markdown',
      id: 'mate-doc-1',
      title: 'notes.md',
      filePath: '/home/bot-1/notes.md',
      relativePath: 'notes.md',
      language: 'markdown',
      mode: 'edit',
      isDirty: false,
      isActive: false,
      sourceFileId: 'mate-doc-1',
      sourceFilePath: '/home/bot-1/notes.md',
      sourceRelativePath: 'notes.md',
      documentVersion: 'v1'
    }
  ]
}

type RpcCall = { method: string; params?: Record<string, unknown> }

afterEach(() => {
  setLocalRuntimeCapabilitiesForTests(null)
  publishBots([], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('teammate workspace under ORCA_LAYOUT_OWNER_IS_MAIN', () => {
  it('routes layout actions on K through local layout.apply with K host IDs and keeps non-layout commands off layout.apply', async () => {
    const calls: RpcCall[] = []
    let onStream: ((response: unknown) => void) | null = null
    vi.stubGlobal('api', {
      ...window.api,
      runtime: {
        call: vi.fn(async (req: RpcCall) => {
          calls.push(req)
          if (req.method === 'layout.apply') {
            return { ok: true, result: { ok: true, result: {} } }
          }
          return { ok: true, result: { updated: true } }
        }),
        subscribe: vi.fn(async (_req: RpcCall, listener: (response: unknown) => void) => {
          onStream = listener
          return { unsubscribe: vi.fn() }
        })
      },
      pty: { kill: vi.fn() }
    })

    setLocalRuntimeCapabilitiesForTests([SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY])
    setBotHostListing({
      hosts: [{ hostId: LOCAL_EXECUTION_HOST_ID, state: 'live' }],
      updateNeeded: []
    })
    publishBots([BOT], { threadReplies: false, webhooks: undefined }, LOCAL_EXECUTION_HOST_ID)

    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      activeView: 'terminal',
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'home-1',
          name: 'Helper',
          folderPath: '/home/bot-1',
          executionHostId: LOCAL_EXECUTION_HOST_ID
        })
      ]
    })
    useAppStore.getState().setActiveWorktree(HOME, LOCAL_EXECUTION_HOST_ID)
    useAppStore.getState().createTab(HOME)

    const mirror = renderHook(() => useTeammateViewMirror())
    act(() => viewTeammateWorkspace(BOT, 'acct-a', 'people-row'))
    await vi.waitFor(() => expect(onStream).not.toBeNull())
    act(() => {
      onStream?.({ ok: true, result: { type: 'snapshot', ...mateFrame } })
    })

    const mateGroupId = useAppStore.getState().groupsByWorktree[VIEW]![0]!.id
    const mateTermId = toWebTerminalSurfaceTabId('mate-t1')
    const mateDocTab = (useAppStore.getState().unifiedTabsByWorktree[VIEW] ?? []).find(
      (t) => t.contentType === 'editor'
    )!

    // 1. Reorder in group -> sends layout.apply moveTab with host tab/group/anchor IDs (never web-terminal- prefix).
    expect(
      reorderTabInGroup(VIEW, {
        kind: 'reorder',
        tabId: mateTermId,
        groupId: mateGroupId,
        tabOrder: [mateDocTab.id, mateTermId]
      })
    ).toBe(true)

    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'layout.apply',
        params: {
          command: expect.objectContaining({
            type: 'moveTab',
            workspace: VIEW,
            tabId: 'mate-t1',
            toGroupId: 'host-g-1',
            index: 1,
            afterTabId: 'mate-doc-1'
          })
        }
      })
    )

    // 2. Split group -> sends layout.apply splitGroup with host tab/group IDs.
    calls.length = 0
    expect(
      moveTabToNewPaneColumn({
        worktreeId: VIEW,
        unifiedTabId: mateTermId,
        groupId: mateGroupId,
        direction: 'right'
      })
    ).toBe('owner')

    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'layout.apply',
        params: {
          command: {
            type: 'splitGroup',
            workspace: VIEW,
            tabId: 'mate-t1',
            besideGroupId: 'host-g-1',
            direction: 'right'
          }
        }
      })
    )

    // 3. Rename and color -> send layout.apply with host tab ID (never web-terminal- prefix).
    calls.length = 0
    useAppStore.getState().setTabCustomTitle(mateTermId, 'Main-Owned Name')
    useAppStore.getState().setTabColor(mateTermId, '#00ff00')
    await vi.waitFor(() => expect(calls.filter((c) => c.method === 'layout.apply')).toHaveLength(2))
    expect(calls).toContainEqual({
      method: 'layout.apply',
      params: {
        command: expect.objectContaining({
          type: 'renameTab',
          workspace: VIEW,
          tabId: 'mate-t1',
          kind: 'custom',
          title: 'Main-Owned Name'
        })
      }
    })
    expect(calls).toContainEqual({
      method: 'layout.apply',
      params: {
        command: expect.objectContaining({
          type: 'setTabProps',
          workspace: VIEW,
          tabId: 'mate-t1',
          color: '#00ff00'
        })
      }
    })

    // 4. Every emitted layout.apply payload passes main's real Zod schema (LayoutApplyParams).
    for (const call of calls.filter((c) => c.method === 'layout.apply')) {
      expect(LayoutApplyParams.safeParse(call.params).success).toBe(true)
    }

    // 5. Group ratio change translates desktop group IDs inside split identity to host group IDs.
    calls.length = 0
    useAppStore.setState((s) => ({
      layoutByWorktree: {
        ...s.layoutByWorktree,
        [VIEW]: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', groupId: mateGroupId },
          second: { type: 'leaf', groupId: 'host-g-2' }
        }
      }
    }))
    setGroupRatioThroughLayoutOwner(VIEW, '', 0.65)
    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'layout.apply',
        params: {
          command: {
            type: 'setGroupRatios',
            workspace: VIEW,
            ratios: [
              {
                path: '',
                ratio: 0.65,
                split: { direction: 'horizontal', first: 'host-g-1', second: 'host-g-2' }
              }
            ]
          }
        }
      })
    )

    // 6. Non-layout commands on K (closeTabs, sleep, startPane) return false so they stay on dedicated RPCs.
    calls.length = 0
    const noop = () => {}
    expect(
      sendLayoutApply(
        useAppStore.getState(),
        VIEW,
        { type: 'closeTabs', tabIds: [mateTermId] },
        { apply: noop, asToday: noop }
      )
    ).toBe(false)
    expect(
      sendLayoutApply(
        useAppStore.getState(),
        VIEW,
        { type: 'startPane', tabId: mateTermId, paneKey: `${mateTermId}::leaf-1` },
        { apply: noop, asToday: noop }
      )
    ).toBe(false)
    expect(calls).toEqual([])

    mirror.unmount()
  })
})
