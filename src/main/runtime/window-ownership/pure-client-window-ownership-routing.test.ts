import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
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
import { eraseRpcMethods, type RpcContext } from '../rpc/core'
import { LAYOUT_APPLY_METHODS } from '../rpc/methods/workspace-layout/workspace-layout'
import type {
  RemoteLayoutUpstreamCallbacks,
  RemoteServerLayoutTransport
} from '../workspace-layout/remote-server-layout-client'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'

const ENV_A = 'wsl:Ubuntu'
const ENV_B = 'wsl:Debian'
const HOST_A = toRuntimeExecutionHostId(ENV_A)
const HOST_B = toRuntimeExecutionHostId(ENV_B)
const WS_REMOTE = 'remote-repo::/home/ubuntu/app'
const WS_SHARED = 'shared-repo::/home/dev/shared'
const WS_PRE_SNAPSHOT = 'remote-repo::/home/ubuntu/pre-snapshot'

type RecordedRemoteApply = {
  readonly envId: string
  readonly command: LayoutCommand
  readonly durable: boolean
}

type FakeRemoteServer = {
  readonly envId: string
  readonly runtimeId: string
  readonly context: ReturnType<typeof testContext>
  model: WorkspaceLayoutModel
  seq: number
  pureClient: boolean
  callbacks: RemoteLayoutUpstreamCallbacks | null
}

function makeStatus(
  envId: string,
  runtimeId: string,
  pureClient = true
): RuntimeHostStatusSnapshot {
  return {
    environmentId: envId,
    pairingRevision: 1,
    sequence: 1,
    checkedAt: 1,
    verification: 'verified',
    transport: 'ready',
    status: {
      runtimeId,
      rendererGraphEpoch: 0,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: pureClient
        ? [LAYOUT_INTENTS_RUNTIME_CAPABILITY, LAYOUT_REMOTE_CLIENT_CAPABILITY]
        : [LAYOUT_INTENTS_RUNTIME_CAPABILITY]
    }
  }
}

function makeRpcContext(runtime: RpcContext['runtime'], windowKey: string): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: layout.apply only reads runtime and windowKey from RpcContext.
  return { runtime, windowKey } as RpcContext
}

function replyGroupId(reply: unknown): string | null {
  if (!reply || typeof reply !== 'object' || !('result' in reply)) {
    return null
  }
  const { result } = reply
  if (!result || typeof result !== 'object' || !('groupId' in result)) {
    return null
  }
  return typeof result.groupId === 'string' ? result.groupId : null
}

async function setupPureClientRuntime(
  serverWorkspaces: readonly { readonly envId: string; readonly workspaces: readonly string[] }[]
) {
  const fixture = await setupMainOwnedWorkspace({ split: true })
  const { runtime } = fixture
  const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
  const noop = createNoopWindowOwnershipPorts()
  runtime.windowOwnership.setPorts({
    windows: {
      ...noop.windows,
      isLive: (key) => liveWindows.has(key),
      isReady: (key) => liveWindows.has(key),
      openWindow: (req) => {
        liveWindows.add(req.windowKey)
        return true
      },
      waitUntilReady: async (key) => liveWindows.has(key),
      closeWindow: (key) => {
        liveWindows.delete(key)
      },
      destroyWindow: (key) => {
        liveWindows.delete(key)
      },
      focusWindow: () => true,
      requestRelease: async (_key, req) => ({ transferId: req.transferId, heldInput: {} }),
      listRegisteredWindowKeys: () => [...liveWindows]
    }
  })

  const servers = new Map<string, FakeRemoteServer>()
  const tabIdsByServerWorkspace = new Map<string, [string, string, string]>()
  for (const spec of serverWorkspaces) {
    const context = testContext()
    let model: WorkspaceLayoutModel | undefined
    for (const ws of spec.workspaces) {
      const built = build(
        context,
        [
          { type: 'createTerminalTab', workspace: ws },
          { type: 'createTerminalTab', workspace: ws },
          { type: 'createTerminalTab', workspace: ws }
        ],
        model
      )
      model = built.model
      tabIdsByServerWorkspace.set(`${spec.envId}|${ws}`, [
        built.results[0]!.tabId!,
        built.results[1]!.tabId!,
        built.results[2]!.tabId!
      ])
    }
    servers.set(spec.envId, {
      envId: spec.envId,
      runtimeId: `rt-${spec.envId}`,
      context,
      model: model ?? build(context, []).model,
      seq: 1,
      pureClient: true,
      callbacks: null
    })
  }

  const remoteApplies: RecordedRemoteApply[] = []
  const statusListeners = new Set<(snapshot: RuntimeHostStatusSnapshot) => void>()
  const transport: RemoteServerLayoutTransport = {
    getInitialStatuses: () =>
      [...servers.values()].map((server) =>
        makeStatus(server.envId, server.runtimeId, server.pureClient)
      ),
    getStatus: (envId) => {
      const server = servers.get(envId)
      return server ? makeStatus(server.envId, server.runtimeId, server.pureClient) : null
    },
    onStatusChanged: (listener) => {
      statusListeners.add(listener)
      return () => {
        statusListeners.delete(listener)
      }
    },
    subscribeLayout: async (envId, callbacks) => {
      const server = servers.get(envId)
      if (server) {
        server.callbacks = callbacks
        callbacks.onResponse({
          id: 'sub',
          ok: true,
          result: {
            type: 'snapshot',
            epoch: `ep-${envId}`,
            seq: server.seq,
            workspaces: Object.entries(server.model.workspaces).map(([key, layout]) => ({
              key,
              layout: publishWorkspaceLayout(layout, LOCAL_EXECUTION_HOST_ID)
            }))
          },
          _meta: { runtimeId: server.runtimeId }
        })
      }
      return { close: () => {} }
    },
    applyLayout: async (envId, command, options) => {
      remoteApplies.push({ envId, command, durable: options?.durable === true })
      const server = servers.get(envId)
      if (!server) {
        return { ok: false, code: 'workspace_not_found' }
      }
      const outcome = applyLayoutCommand(server.model, command, server.context)
      if (!outcome.ok) {
        return outcome
      }
      server.model = outcome.model
      server.seq += 1
      const updated = server.model.workspaces[command.workspace]
      if (updated && server.callbacks) {
        server.callbacks.onResponse({
          id: 'sub',
          ok: true,
          result: {
            type: 'records',
            epoch: `ep-${envId}`,
            seq: server.seq,
            workspaces: [
              {
                key: updated.worktreeId,
                change: 'layout',
                layout: publishWorkspaceLayout(updated, LOCAL_EXECUTION_HOST_ID)
              }
            ]
          },
          _meta: { runtimeId: server.runtimeId }
        })
      }
      return { ok: true, result: outcome.result, frameSeq: server.seq }
    }
  }

  const detach = runtime.remoteServerLayouts.attachTransport(transport)
  await Promise.resolve()

  const layoutApply = eraseRpcMethods(LAYOUT_APPLY_METHODS).find(
    (method) => method.name === 'layout.apply'
  )!
  const callLayoutApply = (windowKey: string, rawParams: unknown) =>
    layoutApply.handler(layoutApply.params!.parse(rawParams), makeRpcContext(runtime, windowKey))

  const downgradeServer = (envId: string): void => {
    const server = servers.get(envId)
    if (!server) {
      return
    }
    server.pureClient = false
    const snapshot = makeStatus(server.envId, server.runtimeId, false)
    for (const listener of statusListeners) {
      listener(snapshot)
    }
  }

  return {
    runtime,
    liveWindows,
    remoteApplies,
    tabIdsOf: (envId: string, ws: string) => tabIdsByServerWorkspace.get(`${envId}|${ws}`)!,
    callLayoutApply,
    downgradeServer,
    cleanup: () => {
      detach()
      runtime.remoteServerLayouts.dispose()
    }
  }
}

function localWorkspace(env: Awaited<ReturnType<typeof setupPureClientRuntime>>) {
  const partition = env.runtime.workspaceLayoutReads.readPartition(LOCAL_EXECUTION_HOST_ID)
  return partition?.layout.workspaces[WORKTREE_ID]
}

async function popOutTab(
  env: Awaited<ReturnType<typeof setupPureClientRuntime>>,
  hostId: ExecutionHostId,
  workspaceKey: string,
  tabId: string
): Promise<{ readonly windowKey: string; readonly groupId: string }> {
  const popOut = await env.runtime.windowOwnership.groups.claimTab(
    { kind: 'tab', hostId, workspaceKey, tabId: toWebTerminalSurfaceTabId(tabId) },
    'new-window',
    { cause: 'user' }
  )
  expect(popOut.ok).toBe(true)
  if (!popOut.ok) {
    throw new Error(`claimTab failed: ${popOut.code}`)
  }
  const share = env.runtime.windowOwnership.shareOf(
    popOut.windowKey,
    workspaceIdentityOf(hostId, workspaceKey)
  )
  expect(share.kind).toBe('groups')
  if (share.kind !== 'groups') {
    throw new Error(`expected groups share, got ${share.kind}`)
  }
  return { windowKey: popOut.windowKey, groupId: [...share.groupIds][0]! }
}

describe('pure-client remote workspace identity resolution and window ownership routing', () => {
  it('routes secondary tab-window split and move commands for pure-client remote', async () => {
    const env = await setupPureClientRuntime([{ envId: ENV_A, workspaces: [WS_REMOTE] }])
    try {
      const [, tab2, tab3] = env.tabIdsOf(ENV_A, WS_REMOTE)
      const webTab3 = toWebTerminalSurfaceTabId(tab3)
      const wsIdentity = workspaceIdentityOf(HOST_A, WS_REMOTE)

      // Pop out tab2 into a secondary tab window and move tab3 into that same tab window.
      const { windowKey: tabWindowKey, groupId: claimedGroupId } = await popOutTab(
        env,
        HOST_A,
        WS_REMOTE,
        tab2
      )
      const joinSecond = await env.runtime.windowOwnership.groups.claimTab(
        { kind: 'tab', hostId: HOST_A, workspaceKey: WS_REMOTE, tabId: webTab3 },
        { windowKey: tabWindowKey },
        { cause: 'user' }
      )
      expect(joinSecond.ok).toBe(true)
      env.remoteApplies.length = 0

      // 1. splitGroup with explicit workspaceHostId runs S7 claim join through applyInCommit.
      const splitReply = await env.callLayoutApply(tabWindowKey, {
        command: {
          type: 'splitGroup',
          workspace: WS_REMOTE,
          tabId: webTab3,
          besideGroupId: claimedGroupId,
          direction: 'right'
        },
        workspaceHostId: HOST_A
      })
      expect(splitReply).toMatchObject({ ok: true })
      const splitGroupId = replyGroupId(splitReply)
      expect(splitGroupId).toBeTruthy()
      expect(env.remoteApplies.at(-1)).toEqual({
        envId: ENV_A,
        command: {
          type: 'splitGroup',
          workspace: WS_REMOTE,
          tabId: tab3,
          besideGroupId: claimedGroupId,
          direction: 'right'
        },
        durable: true
      })
      const shareAfterSplit = env.runtime.windowOwnership.shareOf(tabWindowKey, wsIdentity)
      expect(shareAfterSplit).toEqual({
        kind: 'groups',
        groupIds: new Set([claimedGroupId, splitGroupId!])
      })

      // 2. createEmptyGroup with bare worktreeId (no workspaceHostId) resolves via fallback and joins claim.
      const emptyGroupReply = await env.callLayoutApply(tabWindowKey, {
        command: {
          type: 'createEmptyGroup',
          workspace: WS_REMOTE,
          groupId: 'group-empty-remote',
          split: { besideGroupId: claimedGroupId, direction: 'down' }
        }
      })
      expect(emptyGroupReply).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)).toMatchObject({
        envId: ENV_A,
        command: {
          type: 'createEmptyGroup',
          workspace: WS_REMOTE,
          groupId: 'group-empty-remote'
        },
        durable: true
      })
      expect(env.runtime.windowOwnership.shareOf(tabWindowKey, wsIdentity)).toEqual({
        kind: 'groups',
        groupIds: new Set([claimedGroupId, splitGroupId!, 'group-empty-remote'])
      })

      // 3. Same-owner moveTab with explicit workspaceHostId routes to applyDirect.
      const moveReply = await env.callLayoutApply(tabWindowKey, {
        command: {
          type: 'moveTab',
          workspace: WS_REMOTE,
          tabId: webTab3,
          toGroupId: claimedGroupId,
          index: 1
        },
        workspaceHostId: HOST_A
      })
      expect(moveReply).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)).toEqual({
        envId: ENV_A,
        command: {
          type: 'moveTab',
          workspace: WS_REMOTE,
          tabId: tab3,
          toGroupId: claimedGroupId,
          index: 1
        },
        durable: false
      })

      // 4. Same-owner moveTabs with bare worktreeId routes to applyDirect via fallback.
      const moveTabsReply = await env.callLayoutApply(tabWindowKey, {
        command: {
          type: 'moveTabs',
          workspace: WS_REMOTE,
          toGroupId: claimedGroupId,
          moves: [{ tabId: webTab3, index: 0, afterTabId: null }]
        }
      })
      expect(moveTabsReply).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)).toEqual({
        envId: ENV_A,
        command: {
          type: 'moveTabs',
          workspace: WS_REMOTE,
          toGroupId: claimedGroupId,
          moves: [{ tabId: tab3, index: 0, afterTabId: null }]
        },
        durable: false
      })
    } finally {
      env.cleanup()
    }
  })

  it('rejects non-owners, wrong runtime hints, non-S4 commands, and invalid hosts', async () => {
    const env = await setupPureClientRuntime([{ envId: ENV_A, workspaces: [WS_REMOTE] }])
    try {
      const [, tab2] = env.tabIdsOf(ENV_A, WS_REMOTE)
      const webTab2 = toWebTerminalSurfaceTabId(tab2)
      const { windowKey: tabWindowKey, groupId: claimedGroupId } = await popOutTab(
        env,
        HOST_A,
        WS_REMOTE,
        tab2
      )
      env.remoteApplies.length = 0

      // Unrelated secondary window cannot mutate WS_REMOTE with or without explicit host hint.
      const foreignWithHint = await env.callLayoutApply('win-unrelated', {
        command: {
          type: 'splitGroup',
          workspace: WS_REMOTE,
          tabId: webTab2,
          besideGroupId: claimedGroupId,
          direction: 'right'
        },
        workspaceHostId: HOST_A
      })
      expect(foreignWithHint).toMatchObject({ ok: false, code: 'window_not_owned' })

      const foreignUnqualified = await env.callLayoutApply('win-unrelated', {
        command: {
          type: 'splitGroup',
          workspace: WS_REMOTE,
          tabId: webTab2,
          besideGroupId: claimedGroupId,
          direction: 'right'
        }
      })
      expect(foreignUnqualified).toMatchObject({ ok: false, code: 'window_not_owned' })

      // Owning tab window naming a WRONG runtime host must NEVER fall back to ENV_A.
      const wrongRuntime = await env.callLayoutApply(tabWindowKey, {
        command: {
          type: 'splitGroup',
          workspace: WS_REMOTE,
          tabId: webTab2,
          besideGroupId: claimedGroupId,
          direction: 'right'
        },
        workspaceHostId: HOST_B
      })
      expect(wrongRuntime).toMatchObject({ ok: false, code: 'window_not_owned' })
      expect(env.remoteApplies).toEqual([])

      // Non-S4 commands carrying workspaceHostId are rejected at entry with host_not_owned.
      const localBefore = env.runtime.workspaceLayoutReads.readPartition(LOCAL_EXECUTION_HOST_ID)
      const localBeforeWs = localBefore?.layout.workspaces[WORKTREE_ID]
      const localBeforeGroups = localBeforeWs?.groups ?? []
      const localTabId = localBeforeWs?.tabs[0]?.id ?? 'tab-1'
      const nonS4Close = await env.callLayoutApply(MAIN_WINDOW_KEY, {
        command: {
          type: 'closeTabs',
          workspace: WORKTREE_ID,
          tabIds: [localTabId]
        },
        workspaceHostId: HOST_A
      })
      expect(nonS4Close).toMatchObject({ ok: false, code: 'host_not_owned' })

      const nonS4Rename = await env.callLayoutApply('win-unrelated', {
        command: {
          type: 'renameTabs',
          kind: 'generated',
          renames: [
            {
              workspace: WORKTREE_ID,
              tabId: localTabId,
              title: 'Hijacked'
            }
          ]
        },
        workspaceHostId: HOST_A
      })
      expect(nonS4Rename).toMatchObject({ ok: false, code: 'host_not_owned' })
      expect(env.remoteApplies).toEqual([])
      const localTabsAfter = localWorkspace(env)?.tabs ?? []
      expect(localTabsAfter.map((tab) => tab.id)).toEqual(localBeforeWs?.tabs.map((tab) => tab.id))

      // Main window targeting an unknown runtime for a workspace that ALSO exists locally
      // must fail closed with host_not_owned and never mutate the local workspace.
      const mainUnknownRuntime = await env.callLayoutApply(MAIN_WINDOW_KEY, {
        command: {
          type: 'createEmptyGroup',
          workspace: WORKTREE_ID,
          groupId: 'should-not-hit-local',
          split: { besideGroupId: localBeforeGroups[0]!.id, direction: 'right' }
        },
        workspaceHostId: HOST_B
      })
      expect(mainUnknownRuntime).toMatchObject({ ok: false, code: 'host_not_owned' })
      const localAfter = env.runtime.workspaceLayoutReads.readPartition(LOCAL_EXECUTION_HOST_ID)
      const localAfterGroups = localAfter?.layout.workspaces[WORKTREE_ID]?.groups ?? []
      expect(localAfterGroups.map((group) => group.id)).toEqual(
        localBeforeGroups.map((group) => group.id)
      )

      // Schema accepts only canonicalizable routable runtime:* hosts (rejects local, ssh, and sentinels).
      for (const badHostId of [
        LOCAL_EXECUTION_HOST_ID,
        'ssh:box',
        'not-a-host',
        'runtime:unresolved-owner',
        'runtime:unresolved%2Downer'
      ]) {
        expect(
          LayoutApplyParams.safeParse({
            command: {
              type: 'splitGroup',
              workspace: WS_REMOTE,
              tabId: webTab2,
              besideGroupId: claimedGroupId,
              direction: 'right'
            },
            workspaceHostId: badHostId
          }).success
        ).toBe(false)
      }
      const canonicalized = LayoutApplyParams.safeParse({
        command: {
          type: 'splitGroup',
          workspace: WS_REMOTE,
          tabId: webTab2,
          besideGroupId: claimedGroupId,
          direction: 'right'
        },
        workspaceHostId: 'runtime:wsl:Ubuntu'
      })
      expect(canonicalized.success).toBe(true)
      if (canonicalized.success) {
        expect(canonicalized.data.workspaceHostId).toBe(HOST_A)
      }
    } finally {
      env.cleanup()
    }
  })

  it('stays fail-closed on ambiguity, local collisions, and downgraded hosts', async () => {
    const env = await setupPureClientRuntime([
      { envId: ENV_A, workspaces: [WS_SHARED, WORKTREE_ID] },
      { envId: ENV_B, workspaces: [WS_SHARED] }
    ])
    try {
      // 1. Ambiguity across two active pure-client environments: unqualified lookup stays fail-closed.
      expect(env.runtime.resolveWorkspaceIdentity(WS_SHARED)).toBe(
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_SHARED)
      )

      const [, sharedTab2] = env.tabIdsOf(ENV_A, WS_SHARED)
      const { windowKey: sharedWinKey, groupId: sharedGroupId } = await popOutTab(
        env,
        HOST_A,
        WS_SHARED,
        sharedTab2
      )
      env.remoteApplies.length = 0

      // Even with a single window claim on HOST_A, two active caches keep bare lookup fail-closed.
      const ambiguousBare = await env.callLayoutApply(sharedWinKey, {
        command: {
          type: 'createEmptyGroup',
          workspace: WS_SHARED,
          groupId: 'g-ambiguous',
          split: { besideGroupId: sharedGroupId, direction: 'right' }
        }
      })
      expect(ambiguousBare).toMatchObject({ ok: false, code: 'window_not_owned' })
      expect(env.remoteApplies).toEqual([])

      // Explicit workspaceHostId disambiguates and routes strictly to ENV_A (wrong HOST_B still refused).
      const wrongExplicit = await env.callLayoutApply(sharedWinKey, {
        command: {
          type: 'createEmptyGroup',
          workspace: WS_SHARED,
          groupId: 'g-wrong-host',
          split: { besideGroupId: sharedGroupId, direction: 'right' }
        },
        workspaceHostId: HOST_B
      })
      expect(wrongExplicit).toMatchObject({ ok: false, code: 'window_not_owned' })

      const explicitHostA = await env.callLayoutApply(sharedWinKey, {
        command: {
          type: 'createEmptyGroup',
          workspace: WS_SHARED,
          groupId: 'g-explicit-a',
          split: { besideGroupId: sharedGroupId, direction: 'right' }
        },
        workspaceHostId: HOST_A
      })
      expect(explicitHostA).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)?.envId).toBe(ENV_A)

      // 2. Local workspace protection: ENV_A also holds WORKTREE_ID, but local store owns it too.
      expect(env.runtime.resolveWorkspaceIdentity(WORKTREE_ID)).toBe(
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WORKTREE_ID)
      )

      const [, remoteTwinTab2] = env.tabIdsOf(ENV_A, WORKTREE_ID)
      const { windowKey: twinWinKey, groupId: twinGroupId } = await popOutTab(
        env,
        HOST_A,
        WORKTREE_ID,
        remoteTwinTab2
      )
      env.remoteApplies.length = 0

      // Unqualified command from remote tab window stays bound to local (never hijacks local workspace).
      const localProtected = await env.callLayoutApply(twinWinKey, {
        command: {
          type: 'createEmptyGroup',
          workspace: WORKTREE_ID,
          groupId: 'g-hijack-attempt',
          split: { besideGroupId: twinGroupId, direction: 'right' }
        }
      })
      expect(localProtected).toMatchObject({ ok: false, code: 'window_not_owned' })
      expect(env.remoteApplies).toEqual([])

      // Create a persisted non-empty group with 2 local tabs in local|WORKTREE_ID, then claim that
      // same groupId on HOST_A so both local and remote share an overlapping groupId.
      const localInitGroups = (localWorkspace(env)?.groups ?? []).map((group) => group.id)
      const overlappingLocalGroupId = 'g-overlap-shared'
      const secondLocalTab = await env.callLayoutApply(MAIN_WINDOW_KEY, {
        command: {
          type: 'createTerminalTab',
          workspace: WORKTREE_ID,
          tabId: 'local-tab-2',
          leafId: '33333333-3333-4333-8333-333333333333',
          groupId: overlappingLocalGroupId,
          split: { besideGroupId: localInitGroups[0]!, direction: 'right' }
        }
      })
      expect(secondLocalTab).toMatchObject({ ok: true })
      const thirdLocalTab = await env.callLayoutApply(MAIN_WINDOW_KEY, {
        command: {
          type: 'createTerminalTab',
          workspace: WORKTREE_ID,
          tabId: 'local-tab-3',
          leafId: '44444444-4444-4444-8444-444444444444',
          groupId: overlappingLocalGroupId
        }
      })
      expect(thirdLocalTab).toMatchObject({ ok: true })
      const localGroupIdsBefore = (localWorkspace(env)?.groups ?? []).map((group) => group.id)
      expect(localGroupIdsBefore).toEqual([overlappingLocalGroupId])
      const overlappingGroup = localWorkspace(env)?.groups.find(
        (group) => group.id === overlappingLocalGroupId
      )
      expect(overlappingGroup?.tabOrder).toEqual(
        expect.arrayContaining(['local-tab-2', 'local-tab-3'])
      )

      // Explicit workspaceHostId: HOST_A still reaches ENV_A cleanly while ENV_A is pure-client.
      const twinExplicit = await env.callLayoutApply(twinWinKey, {
        command: {
          type: 'createEmptyGroup',
          workspace: WORKTREE_ID,
          groupId: overlappingLocalGroupId,
          split: { besideGroupId: twinGroupId, direction: 'right' }
        },
        workspaceHostId: HOST_A
      })
      expect(twinExplicit).toMatchObject({ ok: true })
      expect(env.remoteApplies.at(-1)?.envId).toBe(ENV_A)
      const twinShareAfterJoin = env.runtime.windowOwnership.shareOf(
        twinWinKey,
        workspaceIdentityOf(HOST_A, WORKTREE_ID)
      )
      expect(twinShareAfterJoin).toEqual({
        kind: 'groups',
        groupIds: new Set([twinGroupId, overlappingLocalGroupId])
      })

      // 3. Downgraded pure-client host with a stale appliedGroups claim on an overlapping groupId
      // must fail closed with host_not_owned before splitWorkspaces.route and never mutate local|WORKTREE_ID.
      env.downgradeServer(ENV_A)
      expect(env.runtime.remoteServerLayouts.isPureClientHost(HOST_A)).toBe(false)
      env.remoteApplies.length = 0

      const afterDowngrade = await env.callLayoutApply(twinWinKey, {
        command: {
          type: 'splitGroup',
          workspace: WORKTREE_ID,
          tabId: 'local-tab-3',
          besideGroupId: overlappingLocalGroupId,
          direction: 'right'
        },
        workspaceHostId: HOST_A
      })
      expect(afterDowngrade).toMatchObject({ ok: false, code: 'host_not_owned' })
      expect(env.remoteApplies).toEqual([])
      const localGroupIdsAfter = (localWorkspace(env)?.groups ?? []).map((group) => group.id)
      expect(localGroupIdsAfter).toEqual(localGroupIdsBefore)
    } finally {
      env.cleanup()
    }
  })

  it('resolves unique pre-snapshot pure-client claims and rejects conflicts', async () => {
    const runtime = new OrcaRuntimeService(null)
    const detach = runtime.remoteServerLayouts.attachTransport({
      getInitialStatuses: () => [makeStatus(ENV_A, 'rt-a'), makeStatus(ENV_B, 'rt-b')],
      getStatus: (envId) =>
        envId === ENV_A
          ? makeStatus(ENV_A, 'rt-a')
          : envId === ENV_B
            ? makeStatus(ENV_B, 'rt-b')
            : null,
      onStatusChanged: () => () => {},
      subscribeLayout: async () => ({ close: () => {} }),
      applyLayout: async () => null
    })
    try {
      await runtime.windowOwnership.beginRestore(
        Promise.resolve([
          {
            windowKey: 'win-restored-a',
            kind: 'tab',
            payload: encodeWindowOwnershipPayload({
              v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
              claims: [
                {
                  kind: 'group',
                  hostId: HOST_A,
                  workspaceKey: WS_PRE_SNAPSHOT,
                  groupId: 'g-pre-a'
                }
              ],
              view: { activeWorkspace: null, activeRepoId: null }
            })
          }
        ])
      )
      expect(runtime.resolveWorkspaceIdentity(WS_PRE_SNAPSHOT)).toBe(
        workspaceIdentityOf(HOST_A, WS_PRE_SNAPSHOT)
      )

      await runtime.windowOwnership.beginRestore(
        Promise.resolve([
          {
            windowKey: 'win-restored-a',
            kind: 'tab',
            payload: encodeWindowOwnershipPayload({
              v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
              claims: [
                {
                  kind: 'group',
                  hostId: HOST_A,
                  workspaceKey: WS_PRE_SNAPSHOT,
                  groupId: 'g-pre-a'
                }
              ],
              view: { activeWorkspace: null, activeRepoId: null }
            })
          },
          {
            windowKey: 'win-restored-b',
            kind: 'tab',
            payload: encodeWindowOwnershipPayload({
              v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
              claims: [
                {
                  kind: 'group',
                  hostId: HOST_B,
                  workspaceKey: WS_PRE_SNAPSHOT,
                  groupId: 'g-pre-b'
                }
              ],
              view: { activeWorkspace: null, activeRepoId: null }
            })
          }
        ])
      )
      expect(runtime.resolveWorkspaceIdentity(WS_PRE_SNAPSHOT)).toBe(
        workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_PRE_SNAPSHOT)
      )
    } finally {
      detach()
      runtime.remoteServerLayouts.dispose()
    }
  })
})
