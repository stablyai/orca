// Switch-off runtimes must preserve exact base behavior for windowless chat-tab ordering and lazy layout.subscribe without preloading the switch-on layout-owner bundle.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_GLOBAL,
  LAYOUT_OWNER_RESOLVED_ENV,
  type LayoutOwnerStartupScope
} from '../../../../shared/workspace-layout/layout-owner-startup'
import type { WorkspaceLayoutStreamFrame } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'

const originalOwnerEnv = process.env[LAYOUT_OWNER_ENV]
const originalResolvedEnv = process.env[LAYOUT_OWNER_RESOLVED_ENV]
const startupScope: LayoutOwnerStartupScope = globalThis
const originalGlobalOwner = startupScope[LAYOUT_OWNER_GLOBAL]

function restoreLayoutOwnerEnv(): void {
  if (originalOwnerEnv === undefined) {
    delete process.env[LAYOUT_OWNER_ENV]
  } else {
    process.env[LAYOUT_OWNER_ENV] = originalOwnerEnv
  }
  if (originalResolvedEnv === undefined) {
    delete process.env[LAYOUT_OWNER_RESOLVED_ENV]
  } else {
    process.env[LAYOUT_OWNER_RESOLVED_ENV] = originalResolvedEnv
  }
  if (originalGlobalOwner === undefined) {
    delete startupScope[LAYOUT_OWNER_GLOBAL]
  } else {
    startupScope[LAYOUT_OWNER_GLOBAL] = originalGlobalOwner
  }
}

function setSwitchOff(): void {
  vi.resetModules()
  delete startupScope[LAYOUT_OWNER_GLOBAL]
  process.env[LAYOUT_OWNER_RESOLVED_ENV] = 'window'
  process.env[LAYOUT_OWNER_ENV] = 'window'
}

function makeSavedSession(
  worktreeId: string,
  chatTabId: string,
  activeGroupId: string
): WorkspaceSessionState {
  const base = getDefaultWorkspaceSession()
  return {
    ...base,
    activeWorktreeId: worktreeId,
    activeGroupIdByWorktree: { [worktreeId]: activeGroupId },
    tabGroups: {
      [worktreeId]: [
        { id: 'group-1', worktreeId, activeTabId: 'tab-term-1', tabOrder: ['tab-term-1'] },
        { id: 'group-2', worktreeId, activeTabId: chatTabId, tabOrder: [chatTabId] }
      ]
    },
    tabGroupLayouts: {
      [worktreeId]: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.5,
        first: { type: 'leaf', groupId: 'group-1' },
        second: { type: 'leaf', groupId: 'group-2' }
      }
    },
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: 'tab-term-1',
          ptyId: null,
          worktreeId,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      'tab-term-1': {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null
      }
    },
    unifiedTabs: {
      [worktreeId]: [
        {
          id: 'tab-term-1',
          entityId: 'tab-term-1',
          groupId: 'group-1',
          worktreeId,
          contentType: 'terminal',
          label: 'Terminal',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        },
        {
          id: chatTabId,
          entityId: 'session-c',
          groupId: 'group-2',
          worktreeId,
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          label: 'Claude',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 2
        }
      ]
    }
  }
}

// Each test re-imports the whole runtime after resetModules; on CI runners that cold import alone can pass 30s.
describe('switch-off lazy layout paths', { timeout: 120_000 }, () => {
  afterEach(() => {
    vi.resetModules()
    restoreLayoutOwnerEnv()
  })

  it('preserves exact projectSessionTabs saved order and terminal activeTabId on windowless switch-off runtimes', async () => {
    setSwitchOff()
    const { OrcaRuntimeService } = await import('../../orca-runtime')
    const { loadedMainLayoutOwner } = await import('../../../layout-owner/main-layout-owner-slot')
    const { projectSavedSessionTabsOf } =
      await import('../../session-tabs/chat/saved-session-tabs-projection')

    const nullStoreRuntime = new OrcaRuntimeService(null)
    expect(() =>
      nullStoreRuntime.projectStructuredAgentSessionTab({
        workspaceId: 'repo-1::/work/a',
        sessionId: 'session-1',
        agent: 'claude',
        activate: false
      })
    ).not.toThrow()
    await expect(
      nullStoreRuntime.publishStructuredAgentSessionTab({
        workspaceId: 'repo-1::/work/a',
        sessionId: 'session-2',
        agent: 'claude',
        activate: false
      })
    ).resolves.toBeUndefined()
    expect(loadedMainLayoutOwner()).toBeNull()

    const worktreeId = 'repo-1::/work/saved'
    // Saved active group holds a terminal tab: projectSessionTabs returns `<tabId>::<leafId>` and includes non-chat rows.
    const session = makeSavedSession(worktreeId, 'chat-tab:session-c', 'group-1')
    const projected = projectSavedSessionTabsOf(LOCAL_EXECUTION_HOST_ID, session, worktreeId)
    expect(projected?.activeGroupId).toBe('group-1')
    expect(projected?.activeTabId).toBe('tab-term-1::leaf-1')
    expect(projected?.activeTabType).toBe('terminal')
    expect(projected?.tabs.map((tab) => tab.id)).toEqual([
      'tab-term-1::leaf-1',
      'agent-session:session-c'
    ])

    const savedRuntime = new OrcaRuntimeService(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store stub for saved chat tab order read.
      {
        getRepos: () => [
          { id: 'repo-1', path: '/work/saved', displayName: 'saved', badgeColor: '', addedAt: 0 }
        ],
        getWorktreeMeta: () => undefined,
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
        onWorkspaceSessionWritten: () => () => {},
        getSettings: () => ({ tabAutoGenerateTitle: false })
      } as never
    )

    savedRuntime.projectStructuredAgentSessionTab({
      workspaceId: worktreeId,
      sessionId: 'session-c',
      agent: 'claude',
      activate: false
    })
    const snapshot = savedRuntime.mobileSessionTabsByWorktree.get(worktreeId)
    expect(snapshot?.activeGroupId).toBe('group-1')
    expect(snapshot?.tabGroups?.map((group) => group.id)).toEqual(['group-1', 'group-2'])
    expect(snapshot?.tabGroups?.[1]?.tabOrder).toEqual(['agent-session:session-c'])
    expect(loadedMainLayoutOwner()).toBeNull()
  })

  it('serves layout.subscribe via the real lazy WorkspaceLayoutStream with exact base sequence numbers when switch is off', async () => {
    setSwitchOff()
    const { OrcaRuntimeService } = await import('../../orca-runtime')
    const { loadedMainLayoutOwner } = await import('../../../layout-owner/main-layout-owner-slot')
    const { LAZY_LAYOUT_RPC_METHOD_GROUP } =
      await import('../../rpc/methods/workspace-layout/lazy-workspace-layout-rpc-group')

    const worktreeId = 'repo-1::/work/stream'
    let session = makeSavedSession(worktreeId, 'chat-tab:session-c', 'group-2')
    const writeListeners = new Set<(hostId: ExecutionHostId | null) => void>()

    const runtime = new OrcaRuntimeService(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store stub for switch-off layout.subscribe verification.
      {
        getRepos: () => [
          { id: 'repo-1', path: '/work/stream', displayName: 'stream', badgeColor: '', addedAt: 0 }
        ],
        getWorktreeMeta: () => undefined,
        getWorkspaceSession: (hostId?: string | null) =>
          (hostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID ? session : null,
        getWorkspaceSessionHostIds: (): ExecutionHostId[] => [LOCAL_EXECUTION_HOST_ID],
        onWorkspaceSessionWritten: (listener: (hostId: ExecutionHostId | null) => void) => {
          writeListeners.add(listener)
          return () => writeListeners.delete(listener)
        },
        getSettings: () => ({ tabAutoGenerateTitle: false })
      } as never
    )

    expect(loadedMainLayoutOwner()).toBeNull()

    const methods = await LAZY_LAYOUT_RPC_METHOD_GROUP.load()
    const subscribeMethod = methods.find((method) => method.name === 'layout.subscribe')
    if (!subscribeMethod || !('stream' in subscribeMethod) || !subscribeMethod.stream) {
      throw new Error('expected streaming layout.subscribe method')
    }

    const emitted: WorkspaceLayoutStreamFrame[] = []
    const controller = new AbortController()
    let snapshotArrived!: () => void
    const snapshotReady = new Promise<void>((resolve) => {
      snapshotArrived = resolve
    })

    const runPromise = subscribeMethod.handler(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: layout.subscribe accepts an empty params object.
      {} as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal RPC context for layout.subscribe verification.
      { runtime, connectionId: 'test-conn', signal: controller.signal } as never,
      (frame: unknown) => {
        emitted.push(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: layout.subscribe emits WorkspaceLayoutStreamFrame values.
          frame as WorkspaceLayoutStreamFrame
        )
        if (emitted.length === 1) {
          snapshotArrived()
        }
      }
    )

    await snapshotReady
    // Real WorkspaceLayoutStream delivers whole-workspace events during initial flush, so snapshot seq is 1 and epoch is omitted.
    const firstFrame = emitted[0]
    expect(firstFrame?.type).toBe('snapshot')
    if (firstFrame?.type !== 'snapshot') {
      throw new Error('expected snapshot frame')
    }
    expect(firstFrame.seq).toBe(1)
    expect(firstFrame.epoch).toBeUndefined()
    expect(firstFrame.workspaces.map((entry) => entry.key)).toEqual([worktreeId])
    expect(loadedMainLayoutOwner()).toBeNull()

    session = {
      ...session,
      tabsByWorktree: {
        [worktreeId]: [
          ...(session.tabsByWorktree[worktreeId] ?? []),
          {
            id: 'tab-term-2',
            ptyId: null,
            worktreeId,
            title: 'Terminal 2',
            customTitle: null,
            color: null,
            sortOrder: 1,
            createdAt: 3
          }
        ]
      },
      tabGroups: {
        [worktreeId]: [
          {
            id: 'group-1',
            worktreeId,
            activeTabId: 'tab-term-2',
            tabOrder: ['tab-term-1', 'tab-term-2']
          },
          {
            id: 'group-2',
            worktreeId,
            activeTabId: 'chat-tab:session-c',
            tabOrder: ['chat-tab:session-c']
          }
        ]
      },
      unifiedTabs: {
        [worktreeId]: [
          ...(session.unifiedTabs?.[worktreeId] ?? []),
          {
            id: 'tab-term-2',
            entityId: 'tab-term-2',
            groupId: 'group-1',
            worktreeId,
            contentType: 'terminal',
            label: 'Terminal 2',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 3
          }
        ]
      }
    }

    const reply = await runtime.answerLayoutWrite(async () => {
      for (const listener of writeListeners) {
        listener(LOCAL_EXECUTION_HOST_ID)
      }
      return { ok: true as const }
    })
    expect(reply).toEqual({ ok: true, frameSeq: 2 })
    expect(emitted[1]).toMatchObject({
      type: 'workspace',
      key: worktreeId,
      seq: 2
    })

    const partition = runtime.workspaceLayoutReads.readPartition(LOCAL_EXECUTION_HOST_ID)
    expect(partition?.layout.workspaces[worktreeId]?.tabs.map((tab) => tab.id)).toEqual([
      'tab-term-1',
      'chat-tab:session-c',
      'tab-term-2'
    ])

    controller.abort()
    await runPromise
    expect(emitted.at(-1)).toEqual({ type: 'end' })
    expect(loadedMainLayoutOwner()).toBeNull()
  })
})
