import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY } from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { applyLayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-commands'
import type { LayoutCommand } from '../../../../../shared/workspace-layout/workspace-layout-command-types'
import {
  build,
  testContext
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { publishWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutModel } from '../../../../../shared/workspace-layout/workspace-layout-model'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { provideServerLayoutApplyRoutes } from '../../workspace-layout/server/server-layout-apply-routes'
import {
  _resetLayoutFramePositionForTests,
  beginLayoutFramePositions,
  noteLayoutFramePosition
} from '../../workspace-layout/frames/layout-frame-position'
import { createTestStore } from '../../../store/testing/app-store-test-fixture'
import { runtimeOwnedRepoState } from '../../../store/repos/repo.test-fixture'
import { resetWebSessionBrowserPlacementsForTests } from '../placement/web-session-browser-placement'

const ENV = 'env-remote'
const HOST_ID = toRuntimeExecutionHostId(ENV)
const WT = 'repo-1::/remote/workspace'

type Harness = {
  store: ReturnType<typeof createTestStore> | null
  onLayoutApply:
    | ((
        command: LayoutCommand
      ) => Promise<{ ok: true; frameSeq: number; result: Record<string, unknown> }>)
    | null
  onBrowserTabCreate:
    | ((params: Record<string, unknown>) => Promise<{ browserPageId: string; frameSeq: number }>)
    | null
}

const harness = vi.hoisted((): Harness => ({
  store: null,
  onLayoutApply: null,
  onBrowserTabCreate: null
}))

vi.mock('../../../store/index', () => ({
  useAppStore: {
    getState: () => harness.store!.getState(),
    subscribe: (listener: Parameters<ReturnType<typeof createTestStore>['subscribe']>[0]) =>
      harness.store!.subscribe(listener)
  }
}))

vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeStatuses: () => new Map(),
  runtimeHostStatusEntry: () => ({
    status: { capabilities: [BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY] }
  })
}))

vi.mock('@/lib/workspace/creation/surface-policy/client-creation-action-policy', () => ({
  assertRuntimeManagedBrowserCreationAvailable: () => {},
  assertManagedBrowserMaterializationAllowed: () => {}
}))

vi.mock('../../web-session-tabs-sync/identity/web-runtime-session-environment', () => ({
  isWebRuntimeSessionActive: (envId: string) => envId === ENV,
  captureWebSessionIntentOwner: (envId: string) => ({ environmentId: envId, pairingRevision: 1 }),
  matchesWebSessionIntentOwner: () => true,
  captureRuntimeEnvironmentCall:
    () => async (req: { method: string; params: Record<string, unknown> }) => {
      if (req.method === 'browser.tabCreate') {
        return { ok: true, result: await harness.onBrowserTabCreate!(req.params) }
      }
      throw new Error(`Unexpected method ${req.method}`)
    }
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { kind: string; environmentId?: string },
    method: string,
    params: { command: LayoutCommand }
  ) => {
    if (method === 'layout.apply') {
      expect(target).toEqual({ kind: 'environment', environmentId: ENV })
      return harness.onLayoutApply!(params.command)
    }
    throw new Error(`Unexpected RPC ${method}`)
  }
}))

import { resolveWebRuntimeBrowserClientTargetGroup } from './web-runtime-browser-client-target-group'
import { createWebRuntimeSessionBrowserTabOnHost } from './web-runtime-browser-creation'

describe('frame-drawn remote split browser tab creation', () => {
  const cleanups: (() => void)[] = []

  beforeEach(() => {
    resetWebSessionBrowserPlacementsForTests()
    _resetLayoutFramePositionForTests()
    beginLayoutFramePositions(ENV)
    setFrameDrawnServerWorkspaces(ENV, new Set([WT]))
    harness.store = createTestStore()
    harness.store.setState(
      runtimeOwnedRepoState(ENV, 'repo-1', '/remote/workspace', {
        worktreesByRepo: {
          'repo-1': [
            {
              id: WT,
              repoId: 'repo-1',
              path: '/remote/workspace',
              head: 'abc',
              branch: 'main',
              isBare: false,
              isMainWorktree: true,
              displayName: 'main',
              comment: '',
              linkedIssue: null,
              linkedPR: null,
              linkedLinearIssue: null,
              isArchived: false,
              isUnread: false,
              isPinned: false,
              sortOrder: 0,
              lastActivityAt: 0,
              hostId: HOST_ID,
              runtimeOwnerEnvironmentId: ENV
            }
          ]
        }
      })
    )
  })

  afterEach(() => {
    for (const stop of cleanups.splice(0)) {
      stop()
    }
    setFrameDrawnServerWorkspaces(ENV, new Set())
    _resetLayoutFramePositionForTests()
    resetWebSessionBrowserPlacementsForTests()
    harness.onLayoutApply = null
    harness.onBrowserTabCreate = null
  })

  function seedSingleGroupWorkspace(): { model: WorkspaceLayoutModel; leftGroupId: string } {
    const ctx = testContext()
    const { model } = build(ctx, [{ type: 'createTerminalTab', workspace: WT, tabId: 'chat-tab' }])
    const leftGroupId = model.workspaces[WT]!.groups[0]!.id
    harness.store!.setState({
      groupsByWorktree: {
        [WT]: [{ id: leftGroupId, worktreeId: WT, activeTabId: 'chat-tab', tabOrder: ['chat-tab'] }]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: leftGroupId } },
      activeGroupIdByWorktree: { [WT]: leftGroupId },
      unifiedTabsByWorktree: {
        [WT]: [
          {
            id: 'chat-tab',
            entityId: 'chat-tab',
            worktreeId: WT,
            groupId: leftGroupId,
            contentType: 'terminal',
            label: 'Agent triage',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1,
            executionHostId: HOST_ID
          }
        ]
      }
    })
    return { model, leftGroupId }
  }

  it('waits for createEmptyGroup and places the browser tab in the new split group on a server that holds empty groups', async () => {
    let { model, leftGroupId } = seedSingleGroupWorkspace()
    const ctx = testContext()
    let frameSeq = 1
    noteLayoutFramePosition(frameSeq, ENV)

    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
        worktreeId === WT
          ? {
              environmentId: ENV,
              serverTabId: (id) => id,
              desktopTabId: (id) => id,
              redraw: () => {},
              holdsEmptyGroups: true,
              serverLayout: () => publishWorkspaceLayout(model.workspaces[WT]!, HOST_ID)
            }
          : null
      )
    )

    const order: string[] = []
    let releaseCreateEmptyGroup: (() => void) | null = null
    const createEmptyGroupStarted = new Promise<void>((resolve) => {
      harness.onLayoutApply = async (command) => {
        order.push(`layout.apply:${command.type}`)
        resolve()
        // Delay createEmptyGroup to prove browser.tabCreate waits for it before executing.
        await new Promise<void>((done) => {
          releaseCreateEmptyGroup = done
        })
        const applied = applyLayoutCommand(model, command, ctx)
        expect(applied.ok).toBe(true)
        if (applied.ok) {
          model = applied.model
        }
        frameSeq += 1
        noteLayoutFramePosition(frameSeq, ENV)
        return { ok: true, frameSeq, result: applied.ok ? applied.result : {} }
      }
    })

    let receivedTargetGroupId: unknown
    harness.onBrowserTabCreate = async (params) => {
      order.push('browser.tabCreate')
      receivedTargetGroupId = params.targetGroupId
      const pageId = String(params.page)
      const openCmd: LayoutCommand = {
        type: 'openBrowserTab',
        workspace: WT,
        pageId,
        ...(typeof params.targetGroupId === 'string' ? { groupId: params.targetGroupId } : {})
      }
      const applied = applyLayoutCommand(model, openCmd, ctx)
      expect(applied.ok).toBe(true)
      if (applied.ok) {
        model = applied.model
      }
      frameSeq += 1
      noteLayoutFramePosition(frameSeq, ENV)
      return { browserPageId: pageId, frameSeq }
    }

    const targetArgs = resolveWebRuntimeBrowserClientTargetGroup(
      harness.store!.getState(),
      {
        workspaceId: WT,
        split: { sourceGroupId: leftGroupId, splitDirection: 'right' }
      },
      ENV
    )
    const splitGroupId = targetArgs.clientTargetGroupId!
    expect(splitGroupId).toBeTruthy()
    expect(targetArgs.clientTargetGroupCreated).toBe(true)

    const creating = createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: WT,
        url: 'https://github.com/stablyai/orca/issues/72894',
        placementPreference: 'server',
        selectWorktree: false,
        ...targetArgs
      },
      ENV
    )

    await createEmptyGroupStarted
    // Flush microtasks: browser.tabCreate must NOT have fired before createEmptyGroup settles.
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['layout.apply:createEmptyGroup'])

    releaseCreateEmptyGroup!()
    expect(await creating).toBe(true)

    expect(order).toEqual(['layout.apply:createEmptyGroup', 'browser.tabCreate'])
    expect(receivedTargetGroupId).toBe(splitGroupId)

    const groups = model.workspaces[WT]!.groups
    const leftGroup = groups.find((g) => g.id === leftGroupId)
    const rightGroup = groups.find((g) => g.id === splitGroupId)
    expect(leftGroup?.tabOrder).toEqual(['chat-tab'])
    expect(rightGroup?.tabOrder).toHaveLength(1)
  })

  it('omits targetGroupId for a client-created split on an older server that does not hold empty groups', async () => {
    let { model, leftGroupId } = seedSingleGroupWorkspace()
    const ctx = testContext()
    let frameSeq = 1
    noteLayoutFramePosition(frameSeq, ENV)

    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
        worktreeId === WT
          ? {
              environmentId: ENV,
              serverTabId: (id) => id,
              desktopTabId: (id) => id,
              redraw: () => {},
              holdsEmptyGroups: false,
              serverLayout: () => publishWorkspaceLayout(model.workspaces[WT]!, HOST_ID)
            }
          : null
      )
    )

    let receivedTargetGroupId: unknown = 'unset'
    harness.onBrowserTabCreate = async (params) => {
      receivedTargetGroupId = params.targetGroupId
      const pageId = String(params.page)
      const openCmd: LayoutCommand = {
        type: 'openBrowserTab',
        workspace: WT,
        pageId,
        ...(typeof params.targetGroupId === 'string' ? { groupId: params.targetGroupId } : {})
      }
      const applied = applyLayoutCommand(model, openCmd, ctx)
      if (applied.ok) {
        model = applied.model
      }
      frameSeq += 1
      noteLayoutFramePosition(frameSeq, ENV)
      return { browserPageId: pageId, frameSeq }
    }

    const targetArgs = resolveWebRuntimeBrowserClientTargetGroup(
      harness.store!.getState(),
      {
        workspaceId: WT,
        split: { sourceGroupId: leftGroupId, splitDirection: 'right' }
      },
      ENV
    )
    expect(
      await createWebRuntimeSessionBrowserTabOnHost(
        {
          worktreeId: WT,
          url: 'https://github.com/stablyai/orca/issues/72894',
          placementPreference: 'server',
          selectWorktree: false,
          ...targetArgs
        },
        ENV
      )
    ).toBe(true)

    expect(receivedTargetGroupId).toBeUndefined()
  })

  it('aborts the wait immediately when a newer link request supersedes creation while createEmptyGroup is pending', async () => {
    const { model, leftGroupId } = seedSingleGroupWorkspace()
    noteLayoutFramePosition(1, ENV)

    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
        worktreeId === WT
          ? {
              environmentId: ENV,
              serverTabId: (id) => id,
              desktopTabId: (id) => id,
              redraw: () => {},
              holdsEmptyGroups: true,
              serverLayout: () => publishWorkspaceLayout(model.workspaces[WT]!, HOST_ID)
            }
          : null
      )
    )

    let releaseCreateEmptyGroup: (() => void) | null = null
    const createEmptyGroupStarted = new Promise<void>((resolve) => {
      harness.onLayoutApply = async () => {
        resolve()
        await new Promise<void>((done) => {
          releaseCreateEmptyGroup = done
        })
        return { ok: true, frameSeq: 2, result: {} }
      }
    })
    const browserTabCreateCalled = vi.fn()
    harness.onBrowserTabCreate = async () => {
      browserTabCreateCalled()
      return { browserPageId: 'unused', frameSeq: 2 }
    }

    const { beginLinkOpenRequest } = await import('../../../lib/links/link-open-request')
    const isCurrentRequest = beginLinkOpenRequest()
    const targetArgs = resolveWebRuntimeBrowserClientTargetGroup(
      harness.store!.getState(),
      {
        workspaceId: WT,
        split: { sourceGroupId: leftGroupId, splitDirection: 'right' }
      },
      ENV
    )

    const creating = createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: WT,
        url: 'https://github.com/stablyai/orca/issues/72894',
        placementPreference: 'server',
        selectWorktree: false,
        isCurrentRequest,
        ...targetArgs
      },
      ENV
    )

    await createEmptyGroupStarted
    // Supersede the link open while createEmptyGroup is still stalled.
    beginLinkOpenRequest()
    await expect(creating).rejects.toThrow()
    expect(browserTabCreateCalled).not.toHaveBeenCalled()
    releaseCreateEmptyGroup!()
  })
})
