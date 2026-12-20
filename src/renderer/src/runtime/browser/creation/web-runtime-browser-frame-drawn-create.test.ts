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
import { _resetEmptyGroupLayoutOwnerForTests } from '../../workspace-layout/commands/empty-group-layout-owner'
import { provideServerLayoutApplyRoutes } from '../../workspace-layout/server/server-layout-apply-routes'
import {
  _resetLayoutFramePositionForTests,
  beginLayoutFramePositions,
  noteLayoutFramePosition
} from '../../workspace-layout/frames/layout-frame-position'
import { createTestStore } from '../../../store/testing/app-store-test-fixture'
import { runtimeOwnedRepoState } from '../../../store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type * as ClientCreationActionPolicy from '@/lib/workspace/creation/surface-policy/client-creation-action-policy'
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
  onBrowserTabClose:
    | ((params: Record<string, unknown>) => Promise<{ closed: boolean; frameSeq?: number }>)
    | null
  layoutApplyCalls: { target: { kind: string; environmentId?: string }; command: LayoutCommand }[]
  sessionTabsListCalls: number
}

const harness = vi.hoisted((): Harness => ({
  store: null,
  onLayoutApply: null,
  onBrowserTabCreate: null,
  onBrowserTabClose: null,
  layoutApplyCalls: [],
  sessionTabsListCalls: 0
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

vi.mock(
  '@/lib/workspace/creation/surface-policy/client-creation-action-policy',
  async (importOriginal) => {
    const actual = await importOriginal<typeof ClientCreationActionPolicy>()
    return {
      ...actual,
      assertRuntimeManagedBrowserCreationAvailable: (
        state: Parameters<
          typeof ClientCreationActionPolicy.assertRuntimeManagedBrowserCreationAvailable
        >[0],
        runtimeEnvironmentId: string,
        worktreeId?: string
      ) => {
        if (worktreeId) {
          actual.assertPairedRuntimeBrowserFrameOwnerAvailable(
            state,
            runtimeEnvironmentId,
            worktreeId
          )
        }
      },
      assertManagedBrowserMaterializationAllowed: () => {}
    }
  }
)

vi.mock('../../web-session-tabs-sync/identity/web-runtime-session-environment', () => ({
  isWebRuntimeSessionActive: (envId: string) => envId === ENV,
  captureWebSessionIntentOwner: (envId: string) => ({ environmentId: envId, pairingRevision: 1 }),
  matchesWebSessionIntentOwner: () => true,
  captureRuntimeEnvironmentCall:
    () => async (req: { method: string; params: Record<string, unknown> }) => {
      if (req.method === 'browser.tabCreate') {
        return { ok: true, result: await harness.onBrowserTabCreate!(req.params) }
      }
      if (req.method === 'browser.tabClose') {
        return { ok: true, result: await harness.onBrowserTabClose!(req.params) }
      }
      if (req.method === 'session.tabs.list') {
        harness.sessionTabsListCalls += 1
        return {
          ok: true,
          result: {
            worktree: WT,
            publicationEpoch: 'epoch-1',
            snapshotVersion: 2,
            tabs: [],
            activeTabType: null,
            activeTabId: null
          }
        }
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
      harness.layoutApplyCalls.push({ target, command: params.command })
      if (target.kind === 'local') {
        return { ok: false, code: 'workspace_not_found' }
      }
      expect(target).toEqual({ kind: 'environment', environmentId: ENV })
      return harness.onLayoutApply!(params.command)
    }
    throw new Error(`Unexpected RPC ${method}`)
  }
}))

import { resolveWebRuntimeBrowserClientTargetGroup } from './web-runtime-browser-client-target-group'
import { createWebRuntimeSessionBrowserTabOnHost } from './web-runtime-browser-creation'
import { createWebRuntimeBrowserCreationContext } from './web-runtime-browser-creation-context'
import { closeUnreconciledBrowserTab } from './web-runtime-browser-creation-failure'

describe('frame-drawn remote split browser tab creation', () => {
  const cleanups: (() => void)[] = []

  beforeEach(() => {
    resetWebSessionBrowserPlacementsForTests()
    _resetEmptyGroupLayoutOwnerForTests()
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
    _resetEmptyGroupLayoutOwnerForTests()
    _resetLayoutFramePositionForTests()
    resetWebSessionBrowserPlacementsForTests()
    harness.onLayoutApply = null
    harness.onBrowserTabCreate = null
    harness.onBrowserTabClose = null
    harness.layoutApplyCalls = []
    harness.sessionTabsListCalls = 0
  })

  function introduceLocalTwin(): void {
    const existing = harness.store!.getState().worktreesByRepo['repo-1'] ?? []
    harness.store!.setState({
      worktreesByRepo: {
        ...harness.store!.getState().worktreesByRepo,
        'repo-1': [makeWorktree({ id: WT, repoId: 'repo-1', hostId: 'local' }), ...existing]
      }
    })
  }

  function registerServerLayoutRoute(
    getModel: () => WorkspaceLayoutModel,
    holdsEmptyGroups = true
  ): void {
    cleanups.push(
      provideServerLayoutApplyRoutes(ENV, (worktreeId) =>
        worktreeId === WT
          ? {
              environmentId: ENV,
              serverTabId: (id) => id,
              desktopTabId: (id) => id,
              redraw: () => {},
              holdsEmptyGroups,
              serverLayout: () => publishWorkspaceLayout(getModel().workspaces[WT]!, HOST_ID)
            }
          : null
      )
    )
  }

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

    registerServerLayoutRoute(() => model)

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

    registerServerLayoutRoute(() => model, false)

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

    registerServerLayoutRoute(() => model)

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

  it('routes to browser.tabClose instead of reporting success when a host twin appears before the create frame lands', async () => {
    const { model } = seedSingleGroupWorkspace()
    let frameSeq = 1
    noteLayoutFramePosition(frameSeq, ENV)

    registerServerLayoutRoute(() => model)

    let createdPageId = ''
    harness.onBrowserTabCreate = async (params) => {
      createdPageId = String(params.page)
      // Twin discovered before frameSeq 2 arrives; stream advances while WT is excluded.
      introduceLocalTwin()
      setFrameDrawnServerWorkspaces(ENV, new Set())
      frameSeq += 1
      noteLayoutFramePosition(frameSeq, ENV)
      return { browserPageId: createdPageId, frameSeq }
    }
    const tabClose = vi.fn(async () => ({ closed: true, frameSeq: 3 }))
    harness.onBrowserTabClose = tabClose
    const onMaterialized = vi.fn()
    const onFailure = vi.fn()

    const result = await createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: WT,
        url: 'https://github.com/stablyai/orca/issues/72894',
        placementPreference: 'server',
        selectWorktree: false,
        onMaterialized,
        onFailure
      },
      ENV
    )

    expect(result).toBe(false)
    expect(onMaterialized).not.toHaveBeenCalled()
    expect(onFailure).toHaveBeenCalledWith({
      stage: 'materialize',
      code: 'browser_owner_unavailable'
    })
    expect(tabClose).toHaveBeenCalledTimes(1)
    expect(tabClose).toHaveBeenCalledWith(expect.objectContaining({ page: createdPageId }))
    const state = harness.store!.getState()
    expect(state.remoteBrowserPageHandlesByPageId[createdPageId]).toBeUndefined()
    expect(state.browserTabsByWorktree[WT] ?? []).toEqual([])
    expect(
      (state.unifiedTabsByWorktree[WT] ?? []).filter((t) => t.contentType === 'browser')
    ).toEqual([])
  })

  it('routes to browser.tabClose when the frame stream advances without adopting the created page', async () => {
    const { model } = seedSingleGroupWorkspace()
    let frameSeq = 1
    noteLayoutFramePosition(frameSeq, ENV)

    registerServerLayoutRoute(() => model)

    let createdPageId = ''
    harness.onBrowserTabCreate = async (params) => {
      createdPageId = String(params.page)
      // Advance stream sequence without adding the browser tab to WT's published layout.
      frameSeq += 1
      noteLayoutFramePosition(frameSeq, ENV)
      return { browserPageId: createdPageId, frameSeq }
    }
    const tabClose = vi.fn(async () => ({ closed: true, frameSeq: 3 }))
    harness.onBrowserTabClose = tabClose
    const onMaterialized = vi.fn()

    const result = await createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: WT,
        url: 'https://github.com/stablyai/orca/issues/72894',
        placementPreference: 'server',
        selectWorktree: false,
        onMaterialized
      },
      ENV
    )

    expect(result).toBe(false)
    expect(onMaterialized).not.toHaveBeenCalled()
    expect(tabClose).toHaveBeenCalledTimes(1)
    expect(tabClose).toHaveBeenCalledWith(expect.objectContaining({ page: createdPageId }))
    const state = harness.store!.getState()
    expect(state.remoteBrowserPageHandlesByPageId[createdPageId]).toBeUndefined()
    expect(state.browserTabsByWorktree[WT] ?? []).toEqual([])
  })

  it('rejects before browser.tabCreate and closes the empty split on the acknowledged paired owner when a host twin appears while createEmptyGroup is pending', async () => {
    let { model, leftGroupId } = seedSingleGroupWorkspace()
    const ctx = testContext()
    let frameSeq = 1
    noteLayoutFramePosition(frameSeq, ENV)

    registerServerLayoutRoute(() => model)

    let releaseCreateEmptyGroup: (() => void) | null = null
    const createEmptyGroupStarted = new Promise<void>((resolve) => {
      harness.onLayoutApply = async (command) => {
        if (command.type === 'createEmptyGroup') {
          resolve()
          await new Promise<void>((done) => {
            releaseCreateEmptyGroup = done
          })
        }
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
    const browserTabCreateCalled = vi.fn()
    const browserTabCloseCalled = vi.fn()
    harness.onBrowserTabCreate = async () => {
      browserTabCreateCalled()
      return { browserPageId: 'unused', frameSeq: 2 }
    }
    harness.onBrowserTabClose = async () => {
      browserTabCloseCalled()
      return { closed: true, frameSeq: 3 }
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
    introduceLocalTwin()
    releaseCreateEmptyGroup!()

    await expect(creating).rejects.toMatchObject({ code: 'browser_owner_unavailable' })
    await Promise.resolve()
    expect(browserTabCreateCalled).not.toHaveBeenCalled()
    expect(browserTabCloseCalled).not.toHaveBeenCalled()
    expect(harness.layoutApplyCalls).toEqual([
      {
        target: { kind: 'environment', environmentId: ENV },
        command: expect.objectContaining({
          type: 'createEmptyGroup',
          workspace: WT,
          groupId: splitGroupId
        })
      },
      {
        target: { kind: 'environment', environmentId: ENV },
        command: { type: 'closeEmptyGroup', workspace: WT, groupId: splitGroupId }
      }
    ])
    expect(model.workspaces[WT]!.groups.map((g) => g.id)).toEqual([leftGroupId])
    const state = harness.store!.getState()
    expect((state.groupsByWorktree[WT] ?? []).map((g) => g.id)).toEqual([leftGroupId])
    expect(state.remoteBrowserPageHandlesByPageId).toEqual({})
    expect(state.browserTabsByWorktree[WT] ?? []).toEqual([])
    expect(
      (state.unifiedTabsByWorktree[WT] ?? []).filter((t) => t.contentType === 'browser')
    ).toEqual([])
  })

  it('keeps the acknowledged split group on the paired owner when a tab landed in it before compensation arrives', async () => {
    let { model, leftGroupId } = seedSingleGroupWorkspace()
    const ctx = testContext()
    let frameSeq = 1
    noteLayoutFramePosition(frameSeq, ENV)

    registerServerLayoutRoute(() => model)

    let releaseCreateEmptyGroup: (() => void) | null = null
    const createEmptyGroupStarted = new Promise<void>((resolve) => {
      harness.onLayoutApply = async (command) => {
        if (command.type === 'createEmptyGroup') {
          resolve()
          await new Promise<void>((done) => {
            releaseCreateEmptyGroup = done
          })
          const applied = applyLayoutCommand(model, command, ctx)
          expect(applied.ok).toBe(true)
          if (applied.ok) {
            model = applied.model
          }
          // Another tab lands in the split on the paired owner before compensation arrives.
          const occupied = applyLayoutCommand(
            model,
            {
              type: 'createTerminalTab',
              workspace: WT,
              tabId: 'other-tab',
              groupId: command.groupId
            },
            ctx
          )
          expect(occupied.ok).toBe(true)
          if (occupied.ok) {
            model = occupied.model
          }
          frameSeq += 1
          noteLayoutFramePosition(frameSeq, ENV)
          return { ok: true, frameSeq, result: applied.ok ? applied.result : {} }
        }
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
    harness.onBrowserTabCreate = async () => ({ browserPageId: 'unused', frameSeq: 2 })

    const targetArgs = resolveWebRuntimeBrowserClientTargetGroup(
      harness.store!.getState(),
      {
        workspaceId: WT,
        split: { sourceGroupId: leftGroupId, splitDirection: 'right' }
      },
      ENV
    )
    const splitGroupId = targetArgs.clientTargetGroupId!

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
    introduceLocalTwin()
    releaseCreateEmptyGroup!()

    await expect(creating).rejects.toMatchObject({ code: 'browser_owner_unavailable' })
    await Promise.resolve()
    expect(harness.layoutApplyCalls).toContainEqual({
      target: { kind: 'environment', environmentId: ENV },
      command: { type: 'closeEmptyGroup', workspace: WT, groupId: splitGroupId }
    })
    expect(harness.layoutApplyCalls.filter((call) => call.target.kind === 'local')).toEqual([])
    const splitGroup = model.workspaces[WT]!.groups.find((g) => g.id === splitGroupId)
    expect(splitGroup?.tabOrder).toEqual(['other-tab'])
  })

  it('still compensates on the acknowledged paired owner when the local twin already removed the split from renderer groups', async () => {
    let { model, leftGroupId } = seedSingleGroupWorkspace()
    const ctx = testContext()
    let frameSeq = 1
    noteLayoutFramePosition(frameSeq, ENV)

    registerServerLayoutRoute(() => model)

    let releaseCreateEmptyGroup: (() => void) | null = null
    const createEmptyGroupStarted = new Promise<void>((resolve) => {
      harness.onLayoutApply = async (command) => {
        if (command.type === 'createEmptyGroup') {
          resolve()
          await new Promise<void>((done) => {
            releaseCreateEmptyGroup = done
          })
        }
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
    harness.onBrowserTabCreate = async () => ({ browserPageId: 'unused', frameSeq: 2 })

    const targetArgs = resolveWebRuntimeBrowserClientTargetGroup(
      harness.store!.getState(),
      {
        workspaceId: WT,
        split: { sourceGroupId: leftGroupId, splitDirection: 'right' }
      },
      ENV
    )
    const splitGroupId = targetArgs.clientTargetGroupId!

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
    introduceLocalTwin()
    // Simulate a local twin frame already replacing renderer groups before failure cleanup runs.
    harness.store!.setState({
      groupsByWorktree: {
        [WT]: [{ id: leftGroupId, worktreeId: WT, activeTabId: 'chat-tab', tabOrder: ['chat-tab'] }]
      },
      layoutByWorktree: { [WT]: { type: 'leaf', groupId: leftGroupId } },
      activeGroupIdByWorktree: { [WT]: leftGroupId }
    })
    releaseCreateEmptyGroup!()

    await expect(creating).rejects.toMatchObject({ code: 'browser_owner_unavailable' })
    await Promise.resolve()
    expect(harness.layoutApplyCalls).toEqual([
      {
        target: { kind: 'environment', environmentId: ENV },
        command: expect.objectContaining({
          type: 'createEmptyGroup',
          workspace: WT,
          groupId: splitGroupId
        })
      },
      {
        target: { kind: 'environment', environmentId: ENV },
        command: { type: 'closeEmptyGroup', workspace: WT, groupId: splitGroupId }
      }
    ])
    expect(model.workspaces[WT]!.groups.map((g) => g.id)).toEqual([leftGroupId])
  })

  it('reconciles a materialized paired page locally without throwing when an owner conflict skips refresh', async () => {
    const { leftGroupId } = seedSingleGroupWorkspace()
    const localTab = harness.store!.getState().createBrowserTab(WT, 'https://local.example/', {
      targetGroupId: leftGroupId,
      executionHostId: 'local'
    })
    const remoteTab = harness.store!.getState().createBrowserTab(WT, 'https://remote.example/', {
      targetGroupId: leftGroupId,
      browserPageId: 'remote-page-1',
      browserRuntimeEnvironmentId: ENV,
      executionHostId: HOST_ID
    })
    const remotePageId = harness.store!.getState().browserPagesByWorkspace[remoteTab.id]![0]!.id
    harness.store!.getState().setRemoteBrowserPageHandle(remotePageId, {
      environmentId: ENV,
      remotePageId: 'remote-page-1'
    })

    // Host twin appears after materialization; snapshot refresh must be skipped.
    introduceLocalTwin()
    setFrameDrawnServerWorkspaces(ENV, new Set())
    noteLayoutFramePosition(2, ENV)
    const tabClose = vi.fn(async () => ({ closed: true, frameSeq: 2 }))
    harness.onBrowserTabClose = tabClose
    const context = createWebRuntimeBrowserCreationContext(
      { worktreeId: WT, url: 'https://remote.example/', placementPreference: 'server' },
      ENV
    )

    await expect(closeUnreconciledBrowserTab(context, 'remote-page-1')).resolves.toBeUndefined()

    expect(tabClose).toHaveBeenCalledTimes(1)
    expect(tabClose).toHaveBeenCalledWith(expect.objectContaining({ page: 'remote-page-1' }))
    expect(harness.sessionTabsListCalls).toBe(0)
    const state = harness.store!.getState()
    expect(state.remoteBrowserPageHandlesByPageId[remotePageId]).toBeUndefined()
    expect((state.browserTabsByWorktree[WT] ?? []).map((t) => t.id)).toEqual([localTab.id])
    expect(
      (state.unifiedTabsByWorktree[WT] ?? [])
        .filter((t) => t.contentType === 'browser')
        .map((t) => t.entityId)
    ).toEqual([localTab.id])
  })
})
