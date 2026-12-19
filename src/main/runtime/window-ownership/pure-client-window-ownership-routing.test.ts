import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  encodeWindowOwnershipPayload,
  MAIN_WINDOW_KEY,
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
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
import { OrcaRuntimeService } from '../orca-runtime'
import {
  setupMainOwnedWorkspace,
  WORKTREE_ID
} from '../terminal/layout/main-owned-workspace-runtime-fixture'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../ipc/runtime-client/desktop-renderer-runtime-capabilities'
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
const WS_PRE_SNAPSHOT = 'remote-repo::/home/ubuntu/pre-snapshot'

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

async function setupPureClientRuntime(workspaces: readonly string[], useNullStore = false) {
  const runtime = useNullStore
    ? new OrcaRuntimeService(null)
    : (await setupMainOwnedWorkspace({ split: true })).runtime
  const live = new Set<string>([MAIN_WINDOW_KEY])
  const noop = createNoopWindowOwnershipPorts()
  let onNextRelease: (() => void) | null = null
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
      requestRelease: async (_k, r) => {
        const hook = onNextRelease
        onNextRelease = null
        hook?.()
        return { transferId: r.transferId, heldInput: {} }
      },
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
    remoteGroupIdsOf: (ws: string) => (serverModel.workspaces[ws]?.groups ?? []).map((g) => g.id),
    popOut,
    apply: (
      windowKey: string | undefined,
      rawParams: unknown,
      extra?: { pairedDeviceId?: string }
    ) => {
      const desktopCaps =
        windowKey !== undefined && extra?.pairedDeviceId == null
          ? { clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES }
          : {}
      return layoutApply.handler(layoutApply.params!.parse(rawParams), {
        runtime,
        ...(windowKey !== undefined ? { windowKey } : {}),
        ...(extra?.pairedDeviceId ? { pairedDeviceId: extra.pairedDeviceId } : {}),
        ...desktopCaps
      })
    },
    onNextRelease: (hook: () => void) => {
      onNextRelease = hook
    },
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
      const [tab1, tab2, tab3] = env.tabIdsOf(WS_REMOTE)
      const webTab1 = toWebTerminalSurfaceTabId(tab1)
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

      // Cross-owner moveTab into secondary window's claimed group routes via applyInCommit (durable: true).
      const crossMove = {
        type: 'moveTab',
        workspace: WS_REMOTE,
        tabId: webTab1,
        toGroupId: groupId,
        index: 0
      }
      const crossReply = await env.apply(tabWin, { command: crossMove, workspaceHostId: HOST_A })
      expect(crossReply).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)).toEqual({
        envId: ENV_A,
        command: { ...crossMove, tabId: tab1 },
        durable: true
      })
    } finally {
      env.cleanup()
    }
  })

  it('enforces fail-closed ownership, S4, downgraded-host, and schema boundaries', async () => {
    const env = await setupPureClientRuntime([WS_REMOTE, WORKTREE_ID])
    try {
      const [remoteTab1, remoteTab2] = env.tabIdsOf(WS_REMOTE)
      const webTab1 = toWebTerminalSurfaceTabId(remoteTab1)
      const webTab2 = toWebTerminalSurfaceTabId(remoteTab2)
      const { windowKey: tabWin, groupId } = await env.popOut(WS_REMOTE, remoteTab2)
      const mainGroupId = env.remoteGroupIdsOf(WS_REMOTE).find((id) => id !== groupId)!
      env.remoteApplies.length = 0

      const splitCmd = {
        type: 'splitGroup',
        workspace: WS_REMOTE,
        tabId: webTab2,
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

      // Windowless and paired-device callers cannot supply workspaceHostId (host_not_owned).
      const windowless = await env.apply(undefined, { command: splitCmd, workspaceHostId: HOST_A })
      expect(windowless).toMatchObject({ ok: false, code: 'host_not_owned' })
      const paired = await env.apply(
        tabWin,
        { command: splitCmd, workspaceHostId: HOST_A },
        { pairedDeviceId: 'paired-phone-1' }
      )
      expect(paired).toMatchObject({ ok: false, code: 'host_not_owned' })

      // Secondary window naming main-owned hidden group fails closed on BOTH applyDirect & applyInCommit.
      const hiddenEmpty = await env.apply(tabWin, {
        command: {
          type: 'createEmptyGroup',
          workspace: WS_REMOTE,
          groupId: 'g-hidden-empty',
          split: { besideGroupId: mainGroupId, direction: 'right' }
        },
        workspaceHostId: HOST_A
      })
      expect(hiddenEmpty).toMatchObject({ ok: false, code: 'group_not_found' })
      const hiddenSplit = await env.apply(tabWin, {
        command: { ...splitCmd, besideGroupId: mainGroupId },
        workspaceHostId: HOST_A
      })
      expect(hiddenSplit).toMatchObject({ ok: false, code: 'group_not_found' })
      const hiddenCommitMove = await env.apply(tabWin, {
        command: {
          type: 'moveTab',
          workspace: WS_REMOTE,
          tabId: webTab2,
          toGroupId: mainGroupId,
          index: 0
        },
        workspaceHostId: HOST_A
      })
      expect(hiddenCommitMove).toMatchObject({ ok: false, code: 'group_not_found' })
      const hiddenDirectMove = await env.apply(tabWin, {
        command: {
          type: 'moveTab',
          workspace: WS_REMOTE,
          tabId: webTab1,
          toGroupId: mainGroupId,
          index: 0
        },
        workspaceHostId: HOST_A
      })
      expect(hiddenDirectMove).toMatchObject({ ok: false, code: 'group_not_found' })
      expect(env.remoteApplies).toEqual([])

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

      // Mid-quiesce and post-downgrade host drops fail closed without mutating colliding local twin.
      const [twinTab1, twinTab2] = env.tabIdsOf(WORKTREE_ID)
      const webTwinTab1 = toWebTerminalSurfaceTabId(twinTab1)
      const overlapId = 'g-overlap-shared'
      const localInitGroup = env.localWs()?.groups[0]?.id
      const t2 = await env.apply(MAIN_WINDOW_KEY, {
        command: {
          type: 'createTerminalTab',
          workspace: WORKTREE_ID,
          tabId: 'local-tab-2',
          leafId: '33333333-3333-4333-8333-333333333333',
          groupId: overlapId,
          split: { besideGroupId: localInitGroup!, direction: 'right' }
        }
      })
      expect(t2).toMatchObject({ ok: true })
      const t3 = await env.apply(MAIN_WINDOW_KEY, {
        command: {
          type: 'openAgentSessionTab',
          workspace: WORKTREE_ID,
          tabId: webTwinTab1,
          sessionId: 'sess-twin-1',
          agent: 'claude',
          groupId: overlapId
        }
      })
      expect(t3).toMatchObject({ ok: true })
      const localGroupsBefore = (env.localWs()?.groups ?? []).map((g) => g.id)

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

      let downgradedMidQuiesce = false
      env.onNextRelease(() => {
        downgradedMidQuiesce = true
        env.downgradeServer()
      })
      env.remoteApplies.length = 0
      const midQuiesce = await env.apply(twinWin, {
        command: {
          type: 'splitGroup',
          workspace: WORKTREE_ID,
          tabId: webTwinTab1,
          besideGroupId: overlapId,
          direction: 'right'
        },
        workspaceHostId: HOST_A
      })
      expect(downgradedMidQuiesce).toBe(true)
      expect(midQuiesce).toMatchObject({ ok: false, code: 'host_not_owned' })
      expect(env.remoteApplies).toEqual([])
      expect((env.localWs()?.groups ?? []).map((g) => g.id)).toEqual(localGroupsBefore)

      // Post-downgrade command with stale appliedGroups claim also fails closed pre-route.
      let releaseFired = false
      env.onNextRelease(() => {
        releaseFired = true
      })
      const postDowngrade = await env.apply(twinWin, {
        command: {
          type: 'splitGroup',
          workspace: WORKTREE_ID,
          tabId: webTwinTab1,
          besideGroupId: overlapId,
          direction: 'right'
        },
        workspaceHostId: HOST_A
      })
      expect(releaseFired).toBe(false)
      expect(postDowngrade).toMatchObject({ ok: false, code: 'host_not_owned' })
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

  it('fails closed when a split pure-client workspace has no cached layout yet', async () => {
    const env = await setupPureClientRuntime([], true)
    try {
      await env.runtime.windowOwnership.beginRestore(
        Promise.resolve([
          {
            windowKey: 'win-restored-tab',
            kind: 'tab',
            payload: encodeWindowOwnershipPayload({
              v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
              claims: [
                {
                  kind: 'group',
                  hostId: HOST_A,
                  workspaceKey: WS_PRE_SNAPSHOT,
                  groupId: 'g-claimed'
                }
              ],
              view: { activeWorkspace: null, activeRepoId: null }
            })
          }
        ])
      )
      const wsId = workspaceIdentityOf(HOST_A, WS_PRE_SNAPSHOT)
      expect(env.runtime.windowOwnership.groups.isSplitWorkspace(wsId)).toBe(true)
      expect(env.runtime.remoteServerLayouts.readWorkspace(wsId)).toBeUndefined()
      env.remoteApplies.length = 0

      const empty = await env.apply(MAIN_WINDOW_KEY, {
        command: {
          type: 'createEmptyGroup',
          workspace: WS_PRE_SNAPSHOT,
          groupId: 'g-new',
          split: { besideGroupId: 'g-claimed', direction: 'right' }
        },
        workspaceHostId: HOST_A
      })
      expect(empty).toMatchObject({ ok: false, code: 'workspace_not_found' })

      const split = await env.apply(MAIN_WINDOW_KEY, {
        command: {
          type: 'splitGroup',
          workspace: WS_PRE_SNAPSHOT,
          tabId: toWebTerminalSurfaceTabId('tab-1'),
          besideGroupId: 'g-claimed',
          direction: 'right'
        },
        workspaceHostId: HOST_A
      })
      expect(split).toMatchObject({ ok: false, code: 'workspace_not_found' })

      const move = await env.apply(MAIN_WINDOW_KEY, {
        command: {
          type: 'moveTab',
          workspace: WS_PRE_SNAPSHOT,
          tabId: toWebTerminalSurfaceTabId('tab-1'),
          toGroupId: 'g-claimed',
          index: 0
        },
        workspaceHostId: HOST_A
      })
      expect(move).toMatchObject({ ok: false, code: 'workspace_not_found' })
      expect(env.remoteApplies).toEqual([])
    } finally {
      env.cleanup()
    }
  })
})
