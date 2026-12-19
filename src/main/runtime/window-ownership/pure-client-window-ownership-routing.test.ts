import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import {
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import { publishWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { toWebTerminalSurfaceTabId } from '../../../shared/workspace-layout/terminal-surface-id'
import { LayoutApplyParams } from '../../../shared/rpc-contract/workspace-layout/workspace-layout-params'
import {
  build,
  testContext
} from '../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../../../shared/workspace-layout/workspace-layout-commands'
import type { LayoutCommand } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceLayoutModel } from '../../../shared/workspace-layout/workspace-layout-model'
import {
  setupMainOwnedWorkspace,
  WORKTREE_ID
} from '../terminal/layout/main-owned-workspace-runtime-fixture'
import { eraseRpcMethods } from '../rpc/core'
import { LAYOUT_APPLY_METHODS } from '../rpc/methods/workspace-layout/workspace-layout'
import type {
  RemoteLayoutUpstreamCallbacks,
  RemoteServerLayoutTransport
} from '../workspace-layout/remote-server-layout-client'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'

const ENV_A = 'wsl:Ubuntu'
const HOST_A = toRuntimeExecutionHostId(ENV_A)
const HOST_B = toRuntimeExecutionHostId('wsl:Debian')
const WS_REMOTE = 'remote-repo::/home/ubuntu/app'

function makeStatus(pureClient = true): RuntimeHostStatusSnapshot {
  const capabilities = pureClient
    ? [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY]
    : [LAYOUT_INTENTS_RUNTIME_CAPABILITY]
  return {
    environmentId: ENV_A,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId: 'rt-wsl',
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities
    }
  }
}

async function setupPureClientRuntime(workspaces: readonly string[]) {
  const { runtime } = await setupMainOwnedWorkspace({ split: true })
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const noop = createNoopWindowOwnershipPorts()
  runtime.windowOwnership.setPorts({
    windows: {
      ...noop.windows,
      isLive: (k) => live.has(k),
      isReady: (k) => live.has(k),
      openWindow: (r) => {
        live.add(r.windowKey)
        return true
      },
      waitUntilReady: async (k) => live.has(k),
      closeWindow: (k) => void live.delete(k),
      destroyWindow: (k) => void live.delete(k),
      focusWindow: () => true,
      requestRelease: async (_k, r) => ({ transferId: r.transferId, heldInput: {} }),
      listRegisteredWindowKeys: () => [...live]
    }
  })

  const ctx = testContext()
  let model: WorkspaceLayoutModel | undefined
  const tabsByWs = new Map<string, [string, string, string]>()
  for (const ws of workspaces) {
    const built = build(
      ctx,
      [
        { type: 'createTerminalTab', workspace: ws },
        { type: 'createTerminalTab', workspace: ws },
        { type: 'createTerminalTab', workspace: ws }
      ],
      model
    )
    model = built.model
    const [t1, t2, t3] = built.results
    tabsByWs.set(ws, [t1!.tabId!, t2!.tabId!, t3!.tabId!])
  }
  let serverModel = model ?? build(ctx, []).model
  let seq = 1
  let pureClient = true
  let callbacks: RemoteLayoutUpstreamCallbacks | null = null
  const remoteApplies: { envId: string; command: LayoutCommand; durable: boolean }[] = []
  const statusListeners = new Set<(snapshot: RuntimeHostStatusSnapshot) => void>()

  const transport: RemoteServerLayoutTransport = {
    getInitialStatuses: () => [makeStatus(pureClient)],
    getStatus: (envId) => (envId === ENV_A ? makeStatus(pureClient) : null),
    onStatusChanged: (listener) => {
      statusListeners.add(listener)
      return () => void statusListeners.delete(listener)
    },
    subscribeLayout: async (envId, cb) => {
      if (envId === ENV_A) {
        callbacks = cb
        const wsList = Object.entries(serverModel.workspaces).map(([key, layout]) => ({
          key,
          layout: publishWorkspaceLayout(layout, LOCAL_EXECUTION_HOST_ID)
        }))
        cb.onResponse({
          id: 'sub',
          ok: true,
          result: { type: 'snapshot', epoch: 'ep-a', seq, workspaces: wsList },
          _meta: { runtimeId: 'rt-wsl' }
        })
      }
      return { close: () => {} }
    },
    applyLayout: async (envId, command, options) => {
      remoteApplies.push({ envId, command, durable: options?.durable === true })
      const outcome = applyLayoutCommand(serverModel, command, ctx)
      if (!outcome.ok) {
        return outcome
      }
      serverModel = outcome.model
      seq += 1
      const updated = serverModel.workspaces[command.workspace]
      if (updated && callbacks) {
        const layout = publishWorkspaceLayout(updated, LOCAL_EXECUTION_HOST_ID)
        callbacks.onResponse({
          id: 'sub',
          ok: true,
          result: {
            type: 'records',
            epoch: 'ep-a',
            seq,
            workspaces: [{ key: updated.worktreeId, change: 'layout', layout }]
          },
          _meta: { runtimeId: 'rt-wsl' }
        })
      }
      return { ok: true, result: outcome.result, frameSeq: seq }
    }
  }

  const detach = runtime.remoteServerLayouts.attachTransport(transport)
  await Promise.resolve()
  const layoutApply = eraseRpcMethods(LAYOUT_APPLY_METHODS).find((m) => m.name === 'layout.apply')!

  const popOut = async (workspaceKey: string, tabId: string) => {
    const res = await runtime.windowOwnership.groups.claimTab(
      { kind: 'tab', hostId: HOST_A, workspaceKey, tabId: toWebTerminalSurfaceTabId(tabId) },
      'new-window',
      { cause: 'user' }
    )
    if (!res.ok) {
      throw new Error(`claimTab failed: ${res.code}`)
    }
    const share = runtime.windowOwnership.shareOf(
      res.windowKey,
      workspaceIdentityOf(HOST_A, workspaceKey)
    )
    if (share.kind !== 'groups') {
      throw new Error(`expected groups share, got ${share.kind}`)
    }
    return { windowKey: res.windowKey, groupId: [...share.groupIds][0]! }
  }

  return {
    runtime,
    remoteApplies,
    tabIdsOf: (ws: string) => tabsByWs.get(ws)!,
    popOut,
    apply: (windowKey: string, rawParams: unknown) =>
      layoutApply.handler(layoutApply.params!.parse(rawParams), { runtime, windowKey }),
    downgradeServer: () => {
      pureClient = false
      const snapshot = makeStatus(false)
      for (const listener of statusListeners) {
        listener(snapshot)
      }
    },
    localWs: () => {
      const partition = runtime.workspaceLayoutReads.readPartition(LOCAL_EXECUTION_HOST_ID)
      return partition?.layout.workspaces[WORKTREE_ID]
    },
    cleanup: () => {
      detach()
      runtime.remoteServerLayouts.dispose()
    }
  }
}

describe('pure-client remote workspace identity resolution and window ownership routing', () => {
  it('routes secondary tab-window split and move commands via workspaceHostId', async () => {
    const env = await setupPureClientRuntime([WS_REMOTE])
    try {
      const [, tab2, tab3] = env.tabIdsOf(WS_REMOTE)
      const webTab3 = toWebTerminalSurfaceTabId(tab3)
      const wsId = workspaceIdentityOf(HOST_A, WS_REMOTE)
      const { windowKey: tabWin, groupId } = await env.popOut(WS_REMOTE, tab2)
      const joined = await env.runtime.windowOwnership.groups.claimTab(
        { kind: 'tab', hostId: HOST_A, workspaceKey: WS_REMOTE, tabId: webTab3 },
        { windowKey: tabWin },
        { cause: 'user' }
      )
      expect(joined.ok).toBe(true)
      env.remoteApplies.length = 0

      // S7 claim-join splitGroup & createEmptyGroup route via applyInCommit (durable: true).
      const splitCmd = {
        type: 'splitGroup',
        workspace: WS_REMOTE,
        tabId: webTab3,
        besideGroupId: groupId,
        direction: 'right'
      }
      const splitReply = await env.apply(tabWin, { command: splitCmd, workspaceHostId: HOST_A })
      const splitGroupId =
        splitReply &&
        typeof splitReply === 'object' &&
        'result' in splitReply &&
        splitReply.result &&
        typeof splitReply.result === 'object' &&
        'groupId' in splitReply.result &&
        typeof splitReply.result.groupId === 'string'
          ? splitReply.result.groupId
          : null
      expect(splitReply).toMatchObject({ ok: true })
      expect(splitGroupId).toBeTruthy()
      expect(env.remoteApplies.at(-1)).toEqual({
        envId: ENV_A,
        command: { ...splitCmd, tabId: tab3 },
        durable: true
      })
      expect(env.runtime.windowOwnership.shareOf(tabWin, wsId)).toEqual({
        kind: 'groups',
        groupIds: new Set([groupId, splitGroupId!])
      })

      const emptyReply = await env.apply(tabWin, {
        command: {
          type: 'createEmptyGroup',
          workspace: WS_REMOTE,
          groupId: 'group-empty-remote',
          split: { besideGroupId: groupId, direction: 'down' }
        },
        workspaceHostId: HOST_A
      })
      expect(emptyReply).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)).toMatchObject({
        envId: ENV_A,
        command: { type: 'createEmptyGroup', workspace: WS_REMOTE, groupId: 'group-empty-remote' },
        durable: true
      })
      expect(env.runtime.windowOwnership.shareOf(tabWin, wsId)).toEqual({
        kind: 'groups',
        groupIds: new Set([groupId, splitGroupId!, 'group-empty-remote'])
      })

      // Same-owner moveTab & moveTabs route via applyDirect (durable: false).
      const moveCmd = {
        type: 'moveTab',
        workspace: WS_REMOTE,
        tabId: webTab3,
        toGroupId: groupId,
        index: 1
      }
      const moveReply = await env.apply(tabWin, { command: moveCmd, workspaceHostId: HOST_A })
      expect(moveReply).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)).toEqual({
        envId: ENV_A,
        command: { ...moveCmd, tabId: tab3 },
        durable: false
      })

      const moveTabsCmd = {
        type: 'moveTabs',
        workspace: WS_REMOTE,
        toGroupId: groupId,
        moves: [{ tabId: webTab3, index: 0, afterTabId: null }]
      }
      const batchReply = await env.apply(tabWin, { command: moveTabsCmd, workspaceHostId: HOST_A })
      expect(batchReply).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)).toEqual({
        envId: ENV_A,
        command: { ...moveTabsCmd, moves: [{ tabId: tab3, index: 0, afterTabId: null }] },
        durable: false
      })
    } finally {
      env.cleanup()
    }
  })

  it('enforces fail-closed ownership, S4, downgraded-host, and schema boundaries', async () => {
    const env = await setupPureClientRuntime([WS_REMOTE, WORKTREE_ID])
    try {
      const [, remoteTab2] = env.tabIdsOf(WS_REMOTE)
      const { windowKey: tabWin, groupId } = await env.popOut(WS_REMOTE, remoteTab2)
      env.remoteApplies.length = 0

      const splitCmd = {
        type: 'splitGroup',
        workspace: WS_REMOTE,
        tabId: toWebTerminalSurfaceTabId(remoteTab2),
        besideGroupId: groupId,
        direction: 'right'
      }
      // Non-owning window, wrong explicit runtime host, and omitted workspaceHostId fail closed.
      const other = await env.apply('win-other', { command: splitCmd, workspaceHostId: HOST_A })
      expect(other).toMatchObject({ ok: false, code: 'window_not_owned' })
      const wrongHost = await env.apply(tabWin, { command: splitCmd, workspaceHostId: HOST_B })
      expect(wrongHost).toMatchObject({ ok: false, code: 'window_not_owned' })
      const omitted = await env.apply(tabWin, { command: splitCmd })
      expect(omitted).toMatchObject({ ok: false, code: 'window_not_owned' })

      // Non-S4 command carrying workspaceHostId returns host_not_owned without mutating local state.
      const localTabsBefore = (env.localWs()?.tabs ?? []).map((t) => t.id)
      const closeCmd = {
        type: 'closeTabs',
        workspace: WORKTREE_ID,
        tabIds: [localTabsBefore[0] ?? 'tab-1']
      }
      const s4 = await env.apply(MAIN_WINDOW_KEY, { command: closeCmd, workspaceHostId: HOST_A })
      expect(s4).toMatchObject({ ok: false, code: 'host_not_owned' })
      expect((env.localWs()?.tabs ?? []).map((t) => t.id)).toEqual(localTabsBefore)
      expect(env.remoteApplies).toEqual([])

      // Downgraded host with stale appliedGroups claim overlapping a local twin group stays fail-closed.
      const overlapId = 'g-overlap-shared'
      const localInitGroup = env.localWs()?.groups[0]?.id
      const addLocal = (tabId: string, leafId: string, split?: object) =>
        env.apply(MAIN_WINDOW_KEY, {
          command: {
            type: 'createTerminalTab',
            workspace: WORKTREE_ID,
            tabId,
            leafId,
            groupId: overlapId,
            ...(split ? { split } : {})
          }
        })
      const leaf2 = '33333333-3333-4333-8333-333333333333'
      const leaf3 = '44444444-4444-4444-8444-444444444444'
      const localSplit = { besideGroupId: localInitGroup!, direction: 'right' }
      const t2 = await addLocal('local-tab-2', leaf2, localSplit)
      expect(t2).toMatchObject({ ok: true })
      const t3 = await addLocal('local-tab-3', leaf3)
      expect(t3).toMatchObject({ ok: true })
      const localGroupsBefore = (env.localWs()?.groups ?? []).map((g) => g.id)

      const [, twinTab2] = env.tabIdsOf(WORKTREE_ID)
      const { windowKey: twinWin, groupId: twinGroupId } = await env.popOut(WORKTREE_ID, twinTab2)
      const joinReply = await env.apply(twinWin, {
        command: {
          type: 'createEmptyGroup',
          workspace: WORKTREE_ID,
          groupId: overlapId,
          split: { besideGroupId: twinGroupId, direction: 'right' }
        },
        workspaceHostId: HOST_A
      })
      expect(joinReply).toMatchObject({ ok: true })

      env.downgradeServer()
      env.remoteApplies.length = 0
      const downgraded = await env.apply(twinWin, {
        command: {
          type: 'splitGroup',
          workspace: WORKTREE_ID,
          tabId: 'local-tab-3',
          besideGroupId: overlapId,
          direction: 'right'
        },
        workspaceHostId: HOST_A
      })
      expect(downgraded).toMatchObject({ ok: false, code: 'host_not_owned' })
      expect(env.remoteApplies).toEqual([])
      expect((env.localWs()?.groups ?? []).map((g) => g.id)).toEqual(localGroupsBefore)

      // Wire schema accepts only canonicalizable routable runtime:* hosts.
      for (const badHostId of [
        LOCAL_EXECUTION_HOST_ID,
        'ssh:box',
        'runtime:unresolved-owner',
        'runtime:unresolved%2Downer'
      ]) {
        const res = LayoutApplyParams.safeParse({ command: splitCmd, workspaceHostId: badHostId })
        expect(res.success).toBe(false)
      }
      const parsed = LayoutApplyParams.safeParse({
        command: splitCmd,
        workspaceHostId: 'runtime:wsl:Ubuntu'
      })
      expect(parsed.success).toBe(true)
      if (parsed.success) {
        expect(parsed.data.workspaceHostId).toBe('runtime:wsl%3AUbuntu')
      }
    } finally {
      env.cleanup()
    }
  })
})
