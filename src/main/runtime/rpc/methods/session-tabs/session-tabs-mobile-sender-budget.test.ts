import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  MOBILE_BRIDGE_MAX_FRAME_BYTES,
  MOBILE_BRIDGE_MAX_REPLY_BYTES,
  MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES
} from '../../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import type {
  AgentSenderAssociation,
  AgentSenderPublication
} from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import { parsePairingCode } from '../../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import {
  RUNTIME_RPC_REPLY_STAGED_CODE,
  RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
} from '../../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { defineMethod, type RpcContext } from '../../core'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { SESSION_TAB_METHODS } from './session-tabs'
import { subscribeSessionTabsInventory } from './session-tabs-inventory'
import {
  budgetSenderSnapshots,
  stripAgentSenderAssociations
} from './session-tabs-mobile-sender-budget'

const WORKTREE = 'repo::/Users/alice/dev/orca/worktree-fleet'
const BRIDGE_ID = 'a'.repeat(22)

type StreamEventRecord = {
  type?: unknown
  agentSenderAssociations?: unknown
  agentSenderAssociationsOmitted?: unknown
  snapshots?: unknown
}

function asEventRecord(value: unknown): StreamEventRecord {
  if (typeof value !== 'object' || value === null) {
    return {}
  }
  return value
}

function bridgeEventUtf8Bytes(payload: unknown, seq = 1): number {
  return Buffer.byteLength(
    JSON.stringify({ v: 1, type: 'event', id: BRIDGE_ID, seq, payload }),
    'utf8'
  )
}

function buildSenderPublication(
  rowCount: number,
  revision: number,
  worktreeId = WORKTREE
): AgentSenderPublication {
  const associations: AgentSenderAssociation[] = []
  for (let i = 0; i < rowCount; i += 1) {
    const id = String(i).padStart(6, '0')
    associations.push({
      identity: `orca_session_id:session-${id}-4111-8111-111111111111`,
      paneKey: `structured-agent-session-session-${id}-4111-8111-111111111111:leaf-${id}`,
      worktreeId,
      sessionId: `session-${id}-4111-8111-111111111111`
    })
  }
  return {
    associations,
    principals: [],
    attachments: [],
    revision: { epoch: 'epoch-1', revision }
  }
}

function buildTabsSnapshot(
  snapshotVersion: number,
  agentSenderAssociations: AgentSenderPublication,
  options: { worktree?: string; title?: string; extraTerminalCount?: number } = {}
): RuntimeMobileSessionTabsResult {
  const worktree = options.worktree ?? WORKTREE
  const extraTabs: RuntimeMobileSessionTabsResult['tabs'] = []
  const extraCount = options.extraTerminalCount ?? 0
  for (let i = 0; i < extraCount; i += 1) {
    const id = `term-${i}`
    extraTabs.push({
      type: 'terminal',
      id: `${id}::leaf-${i}`,
      title: `Worker terminal ${i} running build pipeline for fleet task ${id}`,
      parentTabId: id,
      leafId: `leaf-${i}`,
      ptyId: `pty-${i}`,
      status: 'ready',
      terminal: `term_handle_${i}`,
      isActive: false
    })
  }
  return {
    worktree,
    publicationEpoch: 'desktop:1',
    snapshotVersion,
    activeGroupId: null,
    activeTabId: 'tab-1',
    activeTabType: 'agent-session',
    agentSenderAssociations,
    tabs: [
      {
        type: 'agent-session',
        id: 'tab-1',
        title: options.title ?? 'Fleet Chat',
        sessionId: 'session-000000-4111-8111-111111111111',
        agent: 'claude',
        isActive: true
      },
      ...extraTabs
    ]
  }
}

function getSubscribeMethod() {
  const method = SESSION_TAB_METHODS.find((entry) => entry.name === 'session.tabs.subscribe')
  if (!method) {
    throw new Error('session.tabs.subscribe not found')
  }
  return method
}

function getListMethod() {
  const method = SESSION_TAB_METHODS.find((entry) => entry.name === 'session.tabs.list')
  if (!method) {
    throw new Error('session.tabs.list not found')
  }
  return method
}

function getListAllMethod() {
  const method = SESSION_TAB_METHODS.find((entry) => entry.name === 'session.tabs.listAll')
  if (!method) {
    throw new Error('session.tabs.listAll not found')
  }
  return method
}

function getActivateMethod() {
  const method = SESSION_TAB_METHODS.find((entry) => entry.name === 'session.tabs.activate')
  if (!method) {
    throw new Error('session.tabs.activate not found')
  }
  return method
}

class BudgetTestRuntime extends OrcaRuntimeService {
  private currentSnapshots: RuntimeMobileSessionTabsResult[]
  private listener: ((snapshot: RuntimeMobileSessionTabsResult, seq: number) => void) | undefined
  private sequence = 1
  activateIncludeAgentSendersCalls: (boolean | undefined)[] = []

  constructor(initial: RuntimeMobileSessionTabsResult[]) {
    super()
    this.currentSnapshots = initial
  }

  override async listMobileSessionTabs(): Promise<RuntimeMobileSessionTabsResult> {
    const first = this.currentSnapshots[0]
    if (!first) {
      throw new Error('Missing snapshot')
    }
    return first
  }

  override async activateMobileSessionTab(
    _worktreeSelector: string,
    _tabId: string,
    _leafId?: string,
    opts?: { includeAgentSenders?: boolean }
  ): Promise<RuntimeMobileSessionTabsResult> {
    this.activateIncludeAgentSendersCalls.push(opts?.includeAgentSenders)
    const first = this.currentSnapshots[0]
    if (!first) {
      throw new Error('Missing snapshot')
    }
    return first
  }

  override onMobileSessionTabsChanged(
    cb: (snapshot: RuntimeMobileSessionTabsResult, seq: number) => void
  ): () => void {
    this.listener = cb
    return () => {
      this.listener = undefined
    }
  }

  override supportsAuthoritativeSessionTabsInventory(): boolean {
    return false
  }

  override async listAllMobileSessionTabsWithChangeSequence(): Promise<{
    snapshots: RuntimeMobileSessionTabsResult[]
    changeSequence: number
  }> {
    return {
      snapshots: this.currentSnapshots,
      changeSequence: this.sequence
    }
  }

  override async listAllMobileSessionTabs(): Promise<RuntimeMobileSessionTabsResult[]> {
    return this.currentSnapshots
  }

  setCurrent(next: RuntimeMobileSessionTabsResult): void {
    this.currentSnapshots = [next]
  }

  setCurrentSnapshots(next: RuntimeMobileSessionTabsResult[]): void {
    this.currentSnapshots = next
  }

  pushUpdate(next: RuntimeMobileSessionTabsResult): void {
    this.currentSnapshots = [next]
    this.sequence += 1
    this.listener?.(next, this.sequence)
  }
}

describe('mobile session.tabs agentSenderAssociations frame budget', () => {
  it('keeps mobile session.tabs.subscribe events within MOBILE_BRIDGE_MAX_FRAME_BYTES and recovers when senders shrink', async () => {
    const oversizedRev1 = buildSenderPublication(3_200, 1)
    const oversizedRev2 = buildSenderPublication(3_300, 2)
    const compactRev3 = buildSenderPublication(5, 3)

    expect(Buffer.byteLength(JSON.stringify(oversizedRev1), 'utf8')).toBeGreaterThan(
      MOBILE_BRIDGE_MAX_FRAME_BYTES
    )

    const runtime = new BudgetTestRuntime([
      buildTabsSnapshot(1, oversizedRev1, { title: 'Tick 1' })
    ])
    const subscribe = getSubscribeMethod()
    const controller = new AbortController()
    const mobileEvents: StreamEventRecord[] = []
    const mobileCtx: RpcContext = {
      runtime,
      connectionId: 'conn-mobile',
      requestId: 'req-mobile-sub',
      pairedDeviceId: 'phone-1',
      clientKind: 'mobile',
      signal: controller.signal
    }

    await subscribe.handler({ worktree: WORKTREE }, mobileCtx, (event) => {
      mobileEvents.push(asEventRecord(event))
    })

    runtime.pushUpdate(buildTabsSnapshot(2, oversizedRev1, { title: 'Tick 2' }))
    runtime.pushUpdate(buildTabsSnapshot(3, oversizedRev2, { title: 'Tick 3' }))
    runtime.pushUpdate(buildTabsSnapshot(4, compactRev3, { title: 'Tick 4' }))
    runtime.pushUpdate(buildTabsSnapshot(5, compactRev3, { title: 'Tick 5' }))
    controller.abort()

    const dataEvents = mobileEvents.filter(
      (event) => event.type === 'snapshot' || event.type === 'updated'
    )
    expect(dataEvents).toHaveLength(5)
    for (const [index, event] of dataEvents.entries()) {
      expect(bridgeEventUtf8Bytes(event, index + 1)).toBeLessThanOrEqual(
        MOBILE_BRIDGE_MAX_FRAME_BYTES
      )
    }

    expect(dataEvents[0]?.agentSenderAssociations).toBeUndefined()
    expect(dataEvents[0]?.agentSenderAssociationsOmitted).toEqual(oversizedRev1.revision)
    // Repeated status ticks at the same oversized revision do not re-emit the omission marker.
    expect(dataEvents[1]?.agentSenderAssociations).toBeUndefined()
    expect(dataEvents[1]?.agentSenderAssociationsOmitted).toBeUndefined()
    expect(dataEvents[2]?.agentSenderAssociations).toBeUndefined()
    expect(dataEvents[2]?.agentSenderAssociationsOmitted).toEqual(oversizedRev2.revision)
    expect(dataEvents[3]?.agentSenderAssociations).toEqual(compactRev3)
    expect(dataEvents[3]?.agentSenderAssociationsOmitted).toBeUndefined()
    expect(dataEvents[4]?.agentSenderAssociations).toBeUndefined()
    expect(dataEvents[4]?.agentSenderAssociationsOmitted).toBeUndefined()

    const desktopRuntime = new BudgetTestRuntime([
      buildTabsSnapshot(1, oversizedRev1, { title: 'Desktop' })
    ])
    const desktopController = new AbortController()
    const desktopEvents: StreamEventRecord[] = []
    await subscribe.handler(
      { worktree: WORKTREE },
      {
        runtime: desktopRuntime,
        connectionId: 'conn-desktop',
        requestId: 'req-desktop-sub',
        pairedDeviceId: 'desktop-1',
        clientKind: 'runtime',
        signal: desktopController.signal
      },
      (event) => {
        desktopEvents.push(asEventRecord(event))
      }
    )
    desktopController.abort()
    expect(desktopEvents[0]?.agentSenderAssociations).toEqual(oversizedRev1)
  })

  it('defers a streamable sender scope when tabs temporarily crowd the frame, then delivers it once tabs shrink', async () => {
    const mediumSenders = buildSenderPublication(1_600, 1)
    const mediumBytes = Buffer.byteLength(JSON.stringify(mediumSenders), 'utf8')
    expect(mediumBytes).toBeGreaterThan(350 * 1024)
    expect(mediumBytes).toBeLessThan(500 * 1024)

    const crowdedSnapshot = buildTabsSnapshot(1, mediumSenders, {
      title: 'Big',
      extraTerminalCount: 1_500
    })
    expect(bridgeEventUtf8Bytes({ type: 'snapshot', ...crowdedSnapshot }, 1)).toBeGreaterThan(
      MOBILE_BRIDGE_MAX_FRAME_BYTES
    )
    const runtime = new BudgetTestRuntime([crowdedSnapshot])
    const subscribe = getSubscribeMethod()
    const controller = new AbortController()
    const events: StreamEventRecord[] = []

    await subscribe.handler(
      { worktree: WORKTREE },
      {
        runtime,
        connectionId: 'conn-defer',
        requestId: 'req-defer',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile',
        signal: controller.signal
      },
      (event) => {
        events.push(asEventRecord(event))
      }
    )
    runtime.pushUpdate(buildTabsSnapshot(2, mediumSenders, { title: 'Small' }))
    runtime.pushUpdate(buildTabsSnapshot(3, mediumSenders, { title: 'Small 2' }))
    controller.abort()

    const dataEvents = events.filter(
      (event) => event.type === 'snapshot' || event.type === 'updated'
    )
    expect(dataEvents).toHaveLength(3)
    for (const [index, event] of dataEvents.entries()) {
      expect(bridgeEventUtf8Bytes(event, index + 1)).toBeLessThanOrEqual(
        MOBILE_BRIDGE_MAX_FRAME_BYTES
      )
    }
    expect(dataEvents[0]?.agentSenderAssociations).toBeUndefined()
    expect(dataEvents[0]?.agentSenderAssociationsOmitted).toEqual(mediumSenders.revision)
    expect(dataEvents[1]?.agentSenderAssociations).toEqual(mediumSenders)
    expect(dataEvents[1]?.agentSenderAssociationsOmitted).toBeUndefined()
    expect(dataEvents[2]?.agentSenderAssociations).toBeUndefined()
    expect(dataEvents[2]?.agentSenderAssociationsOmitted).toBeUndefined()
  })

  it('keeps staged-capable mobile list, listAll, and activate replies up to MOBILE_BRIDGE_MAX_REPLY_BYTES while stripping legacy or over-cap replies', async () => {
    const chunkableSenders = buildSenderPublication(3_200, 1)
    const stagedSenders = buildSenderPublication(22_000, 2)
    const overBridgeSenders = buildSenderPublication(38_000, 3)

    const stagedBytes = Buffer.byteLength(JSON.stringify(stagedSenders), 'utf8')
    expect(stagedBytes).toBeGreaterThan(remoteRpcContentBudget('req-list-staged'))
    expect(stagedBytes).toBeLessThan(MOBILE_BRIDGE_MAX_REPLY_BYTES - 512 * 1024)
    expect(Buffer.byteLength(JSON.stringify(overBridgeSenders), 'utf8')).toBeGreaterThan(
      MOBILE_BRIDGE_MAX_REPLY_BYTES
    )

    const list = getListMethod()
    const listAll = getListAllMethod()
    const activate = getActivateMethod()
    const runtime = new BudgetTestRuntime([buildTabsSnapshot(1, chunkableSenders)])
    const stagedCaps = [RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY]

    const chunkableReply = await list.handler(
      { worktree: WORKTREE },
      {
        runtime,
        requestId: 'req-list-chunkable',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile'
      }
    )
    expect(chunkableReply.agentSenderAssociations).toEqual(chunkableSenders)

    // Between 4 MiB and 8 MiB: legacy non-staged client strips + marks omission; staged-capable client preserves senders.
    runtime.setCurrent(buildTabsSnapshot(2, stagedSenders))
    const legacyListReply = await list.handler(
      { worktree: WORKTREE },
      {
        runtime,
        requestId: 'req-list-legacy',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile'
      }
    )
    expect(Buffer.byteLength(JSON.stringify(legacyListReply), 'utf8')).toBeLessThanOrEqual(
      remoteRpcContentBudget('req-list-legacy')
    )
    expect(legacyListReply.agentSenderAssociations).toBeUndefined()
    expect(legacyListReply.agentSenderAssociationsOmitted).toEqual(stagedSenders.revision)

    const stagedListReply = await list.handler(
      { worktree: WORKTREE },
      {
        runtime,
        requestId: 'req-list-staged',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile',
        clientCapabilities: stagedCaps
      }
    )
    expect(stagedListReply.agentSenderAssociations).toEqual(stagedSenders)
    expect(stagedListReply.agentSenderAssociationsOmitted).toBeUndefined()

    const stagedListAllReply = await listAll.handler(undefined, {
      runtime,
      requestId: 'req-listall-staged',
      pairedDeviceId: 'phone-1',
      clientKind: 'mobile',
      clientCapabilities: stagedCaps
    })
    expect(stagedListAllReply.snapshots[0]?.agentSenderAssociations).toEqual(stagedSenders)

    const stagedActivateReply = await activate.handler(
      { worktree: WORKTREE, tabId: 'tab-1' },
      {
        runtime,
        requestId: 'req-activate-staged',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile',
        clientCapabilities: stagedCaps
      }
    )
    expect(runtime.activateIncludeAgentSendersCalls).toEqual([false])
    expect(stagedActivateReply.agentSenderAssociations).toBeUndefined()
    expect(stagedActivateReply.agentSenderAssociationsOmitted).toBeUndefined()
    expect(Buffer.byteLength(JSON.stringify(stagedActivateReply), 'utf8')).toBeLessThan(4 * 1024)

    runtime.setCurrent(buildTabsSnapshot(2, stagedSenders, { extraTerminalCount: 1 }))
    const desktopActivateReply = await activate.handler(
      { worktree: WORKTREE, tabId: 'term-0::leaf-0' },
      {
        runtime,
        requestId: 'req-activate-desktop',
        pairedDeviceId: 'desktop-1',
        clientKind: 'runtime',
        clientCapabilities: stagedCaps
      }
    )
    expect(runtime.activateIncludeAgentSendersCalls).toEqual([false, undefined])
    expect(desktopActivateReply.agentSenderAssociations).toEqual(stagedSenders)

    // Above 8 MiB mobile bridge cap: even staged-capable mobile strips + marks omission.
    runtime.setCurrent(buildTabsSnapshot(3, overBridgeSenders))
    const overBridgeListReply = await list.handler(
      { worktree: WORKTREE },
      {
        runtime,
        requestId: 'req-list-over-bridge',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile',
        clientCapabilities: stagedCaps
      }
    )
    expect(Buffer.byteLength(JSON.stringify(overBridgeListReply), 'utf8')).toBeLessThanOrEqual(
      MOBILE_BRIDGE_MAX_REPLY_BYTES
    )
    expect(overBridgeListReply.agentSenderAssociations).toBeUndefined()
    expect(overBridgeListReply.agentSenderAssociationsOmitted).toEqual(overBridgeSenders.revision)

    // listAll over 8 MiB keeps the scopes that fit and marks dropped scopes with their omitted revision.
    const wtA = 'repo::/wt-listall-a'
    const wtB = 'repo::/wt-listall-b'
    const fitSenders = buildSenderPublication(22_000, 4, wtA)
    const dropSenders = buildSenderPublication(22_000, 5, wtB)
    runtime.setCurrentSnapshots([
      buildTabsSnapshot(4, fitSenders, { worktree: wtA }),
      buildTabsSnapshot(5, dropSenders, { worktree: wtB })
    ])
    const partialListAll = await listAll.handler(undefined, {
      runtime,
      requestId: 'req-listall-partial',
      pairedDeviceId: 'phone-1',
      clientKind: 'mobile',
      clientCapabilities: stagedCaps
    })
    expect(Buffer.byteLength(JSON.stringify(partialListAll), 'utf8')).toBeLessThanOrEqual(
      MOBILE_BRIDGE_MAX_REPLY_BYTES
    )
    expect(partialListAll.snapshots[0]?.agentSenderAssociations).toEqual(fitSenders)
    expect(partialListAll.snapshots[1]?.agentSenderAssociations).toBeUndefined()
    expect(partialListAll.snapshots[1]?.agentSenderAssociationsOmitted).toEqual(
      dropSenders.revision
    )
  })

  it('keeps the sender scopes that fit a mobile session.tabs.subscribeAll census and retries the omitted one', async () => {
    const wtA = 'repo::/wt-a'
    const wtB = 'repo::/wt-b'
    const sendersA = buildSenderPublication(1_800, 1, wtA)
    const sendersB = buildSenderPublication(1_800, 1, wtB)
    const snapA = buildTabsSnapshot(1, sendersA, { worktree: wtA })
    const snapB = buildTabsSnapshot(1, sendersB, { worktree: wtB })

    const runtime = new BudgetTestRuntime([snapA, snapB])
    const controller = new AbortController()
    const events: StreamEventRecord[] = []
    await subscribeSessionTabsInventory(
      {
        runtime,
        connectionId: 'conn-inv',
        requestId: 'req-inv',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile',
        signal: controller.signal
      },
      (event) => {
        events.push(asEventRecord(event))
      }
    )
    runtime.pushUpdate(buildTabsSnapshot(2, sendersB, { worktree: wtB, title: 'Tick' }))
    controller.abort()

    const census = events.find((event) => event.type === 'snapshots')
    expect(bridgeEventUtf8Bytes(census, 1)).toBeLessThanOrEqual(MOBILE_BRIDGE_MAX_FRAME_BYTES)
    expect(census?.snapshots).toMatchObject([{ worktree: wtA }, { worktree: wtB }])
    const [censusA, censusB] = Array.isArray(census?.snapshots)
      ? census.snapshots.map(asEventRecord)
      : []
    expect(censusA?.agentSenderAssociations).toEqual(sendersA)
    expect(censusA?.agentSenderAssociationsOmitted).toBeUndefined()
    expect(censusB?.agentSenderAssociations).toBeUndefined()
    expect(censusB?.agentSenderAssociationsOmitted).toEqual(sendersB.revision)
    const update = events.find((event) => event.type === 'updated')
    expect(update?.agentSenderAssociations).toEqual(sendersB)
    expect(update?.agentSenderAssociationsOmitted).toBeUndefined()
  })

  it('keeps relayed mobile >4 MiB list/listAll/activate single-frame and never stages replies on the execution server', async () => {
    const stagedSenders = buildSenderPublication(22_000, 7)
    expect(Buffer.byteLength(JSON.stringify(stagedSenders), 'utf8')).toBeGreaterThan(
      remoteRpcContentBudget('req-relayed')
    )
    const runtime = new BudgetTestRuntime([buildTabsSnapshot(1, stagedSenders)])
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-relayed-staged-'))
    const oversizedMethod = defineMethod({
      name: 'worktree.list',
      permission: 'workspace',
      share: 'not-shared',
      params: null,
      handler: async () => ({ blob: 'x'.repeat(4.5 * 1024 * 1024) })
    })
    class RelayedTestServer extends OrcaRuntimeRpcServer {
      syncDelegated(parentDeviceId: string, phones: readonly { phoneKey: string; name: string }[]) {
        return this.syncDelegatedMobileDevices(parentDeviceId, phones)
      }
    }
    const server = new RelayedTestServer({
      runtime,
      userDataPath,
      enableWebSocket: true,
      wsPort: 0,
      methods: [...SESSION_TAB_METHODS, oversizedMethod]
    })
    try {
      await server.start()
      const desktopOffer = server.createPairingOffer({
        address: '127.0.0.1',
        scope: 'runtime',
        name: 'Paired Desktop'
      })
      if (!desktopOffer.available) {
        throw new Error('Desktop pairing unavailable')
      }
      const synced = server.syncDelegated(desktopOffer.deviceId, [
        { phoneKey: 'phone-key-1', name: 'Relayed Phone' }
      ])
      const delegated = synced.devices[0]
      if (!delegated) {
        throw new Error('Delegated phone not created')
      }
      const parsedOffer = parsePairingCode(desktopOffer.pairingUrl)
      if (!parsedOffer) {
        throw new Error('Invalid pairing offer')
      }
      const relayedConnection = {
        ...pairedRuntimeConnectionFromOffer(parsedOffer),
        credential: { kind: 'token' as const, deviceToken: delegated.token },
        pairedDeviceId: delegated.deviceId
      }

      // Even if an older paired desktop still advertises rpc.staged-reply.v1 on the relayed socket,
      // the execution server must stay single-frame and never stage replies.
      const listResponse = await sendRemoteRuntimeRequestOnSocket<RuntimeMobileSessionTabsResult>(
        relayedConnection,
        'session.tabs.list',
        { worktree: WORKTREE },
        10_000,
        undefined,
        undefined,
        undefined,
        [RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY]
      )
      expect(listResponse.ok).toBe(true)
      if (listResponse.ok) {
        expect(listResponse.result.agentSenderAssociations).toBeUndefined()
        expect(listResponse.result.agentSenderAssociationsOmitted).toEqual(stagedSenders.revision)
      }

      const listAllResponse = await sendRemoteRuntimeRequestOnSocket<{
        snapshots: RuntimeMobileSessionTabsResult[]
      }>(
        relayedConnection,
        'session.tabs.listAll',
        undefined,
        10_000,
        undefined,
        undefined,
        undefined,
        [RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY]
      )
      expect(listAllResponse.ok).toBe(true)
      if (listAllResponse.ok) {
        expect(listAllResponse.result.snapshots[0]?.agentSenderAssociations).toBeUndefined()
        expect(listAllResponse.result.snapshots[0]?.agentSenderAssociationsOmitted).toEqual(
          stagedSenders.revision
        )
      }

      const activateResponse =
        await sendRemoteRuntimeRequestOnSocket<RuntimeMobileSessionTabsResult>(
          relayedConnection,
          'session.tabs.activate',
          { worktree: WORKTREE, tabId: 'tab-1' },
          10_000,
          undefined,
          undefined,
          undefined,
          [RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY]
        )
      expect(activateResponse.ok).toBe(true)
      if (activateResponse.ok) {
        expect(activateResponse.result.agentSenderAssociations).toBeUndefined()
        expect(activateResponse.result.agentSenderAssociationsOmitted).toBeUndefined()
      }

      // Non-tabs >4 MiB replies on a relayed mobile socket must return reply_too_large, never reply_staged.
      const oversizedResponse = await sendRemoteRuntimeRequestOnSocket(
        relayedConnection,
        'worktree.list',
        undefined,
        10_000,
        undefined,
        undefined,
        undefined,
        [RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY]
      )
      expect(oversizedResponse.ok).toBe(false)
      if (!oversizedResponse.ok) {
        expect(oversizedResponse.error.code).toBe(RUNTIME_RPC_REPLY_TOO_LARGE_CODE)
        expect(oversizedResponse.error.code).not.toBe(RUNTIME_RPC_REPLY_STAGED_CODE)
      }
    } finally {
      await server.stop().catch(() => {})
      rmSync(userDataPath, { recursive: true, force: true })
    }
  })

  it('preserves omission markers in budgetSenderSnapshots near the cap and retries markers on subsequent subscribe frames', async () => {
    const wtA = 'repo::/wt-near-a'
    const wtB = 'repo::/wt-near-b'
    const sendersA = buildSenderPublication(50, 1, wtA)
    const sendersB = buildSenderPublication(50, 2, wtB)
    const snapA = buildTabsSnapshot(1, sendersA, { worktree: wtA })
    const snapB = buildTabsSnapshot(1, sendersB, { worktree: wtB })

    // Pick a budget where keeping snapA's full senders leaves only ~30 bytes (<60-95B omission marker for snapB).
    const withOnlyA = { snapshots: [snapA, stripAgentSenderAssociations(snapB)] }
    const tightCap = Buffer.byteLength(JSON.stringify(withOnlyA), 'utf8') + 30
    const budgeted = budgetSenderSnapshots({ snapshots: [snapA, snapB] }, tightCap)
    expect(Buffer.byteLength(JSON.stringify(budgeted), 'utf8')).toBeLessThanOrEqual(tightCap)
    for (const snapshot of budgeted.snapshots) {
      expect(
        snapshot.agentSenderAssociations !== undefined ||
          snapshot.agentSenderAssociationsOmitted !== undefined
      ).toBe(true)
    }

    // On subscribe, if frame 1 is within ~20 bytes of the frame cap so the marker cannot fit,
    // frame 2 at the same revision retries and emits agentSenderAssociationsOmitted once space opens.
    const hugeSenders = buildSenderPublication(3_200, 9)
    const crowdedBase = buildTabsSnapshot(1, hugeSenders, { extraTerminalCount: 1 })
    const termTab = crowdedBase.tabs[1]
    if (!termTab) {
      throw new Error('Missing terminal tab')
    }
    const bareEmpty: RuntimeMobileSessionTabsResult = {
      ...stripAgentSenderAssociations(crowdedBase),
      tabs: [{ ...termTab, title: '' }]
    }
    const padLength =
      MOBILE_BRIDGE_STREAM_EVENT_PAYLOAD_BUDGET_BYTES -
      Buffer.byteLength(JSON.stringify({ type: 'snapshot', ...bareEmpty }), 'utf8') -
      20
    const crowded: RuntimeMobileSessionTabsResult = {
      ...crowdedBase,
      tabs: [{ ...termTab, title: 't'.repeat(Math.max(1, padLength)) }]
    }
    const runtime = new BudgetTestRuntime([crowded])
    const subscribe = getSubscribeMethod()
    const controller = new AbortController()
    const events: StreamEventRecord[] = []
    await subscribe.handler(
      { worktree: WORKTREE },
      {
        runtime,
        connectionId: 'conn-retry-marker',
        requestId: 'req-retry-marker',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile',
        signal: controller.signal
      },
      (event) => {
        events.push(asEventRecord(event))
      }
    )
    runtime.pushUpdate(buildTabsSnapshot(2, hugeSenders, { title: 'Short' }))
    runtime.pushUpdate(buildTabsSnapshot(3, hugeSenders, { title: 'Short 2' }))
    controller.abort()

    const dataEvents = events.filter(
      (event) => event.type === 'snapshot' || event.type === 'updated'
    )
    expect(dataEvents).toHaveLength(3)
    expect(dataEvents[0]?.agentSenderAssociationsOmitted).toBeUndefined()
    expect(dataEvents[1]?.agentSenderAssociationsOmitted).toEqual(hugeSenders.revision)
    expect(dataEvents[2]?.agentSenderAssociationsOmitted).toBeUndefined()
  })
})
