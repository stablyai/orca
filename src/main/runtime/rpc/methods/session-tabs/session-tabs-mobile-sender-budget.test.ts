import { describe, expect, it } from 'vitest'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import type {
  AgentSenderAssociation,
  AgentSenderPublication
} from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { RpcContext } from '../../core'
import { SESSION_TAB_METHODS } from './session-tabs'
import { subscribeSessionTabsInventory } from './session-tabs-inventory'

const WORKTREE = 'repo::/Users/alice/dev/orca/worktree-fleet'
const BRIDGE_ID = 'a'.repeat(22)

type StreamEventRecord = {
  type?: unknown
  agentSenderAssociations?: unknown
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

class BudgetTestRuntime extends OrcaRuntimeService {
  private currentSnapshots: RuntimeMobileSessionTabsResult[]
  private listener: ((snapshot: RuntimeMobileSessionTabsResult, seq: number) => void) | undefined
  private sequence = 1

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
    expect(dataEvents[1]?.agentSenderAssociations).toBeUndefined()
    expect(dataEvents[2]?.agentSenderAssociations).toBeUndefined()
    expect(dataEvents[3]?.agentSenderAssociations).toEqual(compactRev3)
    expect(dataEvents[4]?.agentSenderAssociations).toBeUndefined()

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
    expect(dataEvents[1]?.agentSenderAssociations).toEqual(mediumSenders)
    expect(dataEvents[2]?.agentSenderAssociations).toBeUndefined()
  })

  it('keeps mobile session.tabs.list within remote reply budget while retaining chunkable sender sets', async () => {
    const chunkableSenders = buildSenderPublication(3_200, 1)
    const extremeSenders = buildSenderPublication(19_000, 2)
    expect(Buffer.byteLength(JSON.stringify(extremeSenders), 'utf8')).toBeGreaterThan(
      remoteRpcContentBudget('req-list-extreme')
    )

    const list = getListMethod()
    const runtime = new BudgetTestRuntime([buildTabsSnapshot(1, chunkableSenders)])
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

    runtime.setCurrent(buildTabsSnapshot(2, extremeSenders))
    const extremeReply = await list.handler(
      { worktree: WORKTREE },
      {
        runtime,
        requestId: 'req-list-extreme',
        pairedDeviceId: 'phone-1',
        clientKind: 'mobile'
      }
    )
    expect(Buffer.byteLength(JSON.stringify(extremeReply), 'utf8')).toBeLessThanOrEqual(
      remoteRpcContentBudget('req-list-extreme')
    )
    expect(extremeReply.agentSenderAssociations).toBeUndefined()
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
    expect(censusB?.agentSenderAssociations).toBeUndefined()
    const update = events.find((event) => event.type === 'updated')
    expect(update?.agentSenderAssociations).toEqual(sendersB)
  })
})
