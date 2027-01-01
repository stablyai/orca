// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { TERMINAL_AGENT_ID_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeStatus
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { useAppStore } from '@/store/index'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createWebSessionTabsSnapshotPatch } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { applyWebSessionTabsStorePatch } from '@/runtime/web-session-tabs-sync/snapshots/store-patch'
import { recoverMirroredTerminalOrphansBeforeApply } from '@/runtime/web-session-tabs-sync/terminal-handles/mirror-terminal-orphan-recovery'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { acceptReplayedWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/state'
import { recordReceivedWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/tracking/tracking'
import { decideWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/tracking/tracking-decisions'
import { clearWebSessionTabsTrackingForWorktree } from '@/runtime/web-session-tabs-sync/tracking/tracking-lifecycle'

const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'
const DELAY_MS = 5_000

type RpcReq = {
  selector: string
  method: string
  params?: Record<string, unknown>
  expectedEnvironmentRuntimeId?: string
}
type HostOpts = {
  runtimeId?: string
  appVersion?: string
  capabilities?: string[]
  pairingRevision?: number
  withoutSnapshot?: boolean
}

const ok = <T>(result: T, runtimeId = 'rt-1'): RuntimeRpcResponse<T> => ({
  id: 'rpc',
  ok: true,
  result,
  _meta: { runtimeId }
})
const err = (code: string, runtimeId = 'rt-1'): RuntimeRpcResponse<never> => ({
  id: 'rpc',
  ok: false,
  error: { code, message: code },
  _meta: { runtimeId }
})
const readyRow = (
  parentTabId: string,
  leafId: string,
  handle: string,
  agentStatus?: RuntimeMobileSessionTerminalClientTab['agentStatus']
): RuntimeMobileSessionTerminalClientTab => ({
  type: 'terminal',
  id: `${parentTabId}::${leafId}`,
  parentTabId,
  leafId,
  title: parentTabId,
  isActive: false,
  status: 'ready',
  terminal: handle,
  ...(agentStatus ? { agentStatus } : {})
})
const tabIds = (wt: string): string[] =>
  (useAppStore.getState().tabsByWorktree[wt] ?? []).map((t) => t.id)
const leafIdsOf = (hostTabId: string): string[] => {
  const root =
    useAppStore.getState().terminalLayoutsByTabId[toWebTerminalSurfaceTabId(hostTabId)]?.root
  if (!root) {
    return []
  }
  const walk = (n: typeof root): string[] =>
    n.type === 'leaf' ? [n.leafId] : [...walk(n.first), ...walk(n.second)]
  return walk(root)
}
const wtParam = (req: RpcReq): string => String(req.params?.worktree ?? '').replace(/^id:/, '')

let savedApi: typeof window.api
let catalog: ReturnType<typeof publicRuntimeEnvironment>[] = []
let rpcHandler: (req: RpcReq) => RuntimeRpcResponse<unknown> | Promise<RuntimeRpcResponse<unknown>>

function registerHost(environmentId: string, opts: HostOpts = {}): void {
  const pairingRevision = opts.pairingRevision ?? 1
  const status: RuntimeStatus = {
    runtimeId: opts.runtimeId ?? 'rt-1',
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 1,
    liveLeafCount: 1,
    runtimeProtocolVersion: 3,
    minCompatibleRuntimeClientVersion: 2,
    ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
    ...(opts.capabilities ? { capabilities: opts.capabilities } : {})
  }
  catalog = [
    ...catalog.filter((e) => e.id !== environmentId),
    publicRuntimeEnvironment({ id: environmentId, pairingRevision })
  ]
  useAppStore.getState().setRuntimeEnvironments(catalog)
  replaceRuntimeEnvironmentRevisions(catalog)
  if (opts.withoutSnapshot) {
    useAppStore.getState().setRuntimeEnvironmentStatus(environmentId, { status, checkedAt: 100 })
    return
  }
  const prev = useAppStore.getState().runtimeStatusByEnvironmentId.get(environmentId)
  useAppStore.getState().applyRuntimeHostStatusSnapshot({
    environmentId,
    pairingRevision,
    sequence: (prev?.snapshot?.sequence ?? 0) + 1,
    checkedAt: 100,
    status,
    verification: 'verified',
    transport: 'ready'
  })
}

async function deliver(
  env: string,
  snapshot: RuntimeMobileSessionTabsResult,
  runtimeId = 'rt-1',
  pairingRevision = 1
): Promise<void> {
  recordReceivedWebSessionTabsSnapshot(env, snapshot, undefined, runtimeId)
  const recovered = await recoverMirroredTerminalOrphansBeforeApply(
    useAppStore.getState(),
    snapshot,
    env,
    {
      expectedEnvironmentPairingRevision: pairingRevision,
      expectedRuntimeId: runtimeId,
      getCurrentState: () => useAppStore.getState()
    }
  )
  if (!recovered) {
    return
  }
  const decision = decideWebSessionTabsSnapshot(recovered, env, runtimeId)
  if (!decision.apply) {
    return
  }
  applyWebSessionTabsStorePatch(
    createWebSessionTabsSnapshotPatch(recovered, env),
    {
      frames: [
        {
          environmentId: env,
          worktreeId: recovered.worktree,
          source: recovered,
          decision,
          expectedEnvironmentPairingRevision: pairingRevision
        }
      ]
    },
    recovered
  )()
}

function unbindLeaf(hostTabId: string, leafId: string): void {
  const localId = toWebTerminalSurfaceTabId(hostTabId)
  useAppStore.setState((s) => {
    const layout = s.terminalLayoutsByTabId[localId]
    if (!layout) {
      return s
    }
    const next = { ...layout.ptyIdsByLeafId }
    delete next[leafId]
    return {
      terminalLayoutsByTabId: {
        ...s.terminalLayoutsByTabId,
        [localId]: { ...layout, ptyIdsByLeafId: next }
      },
      ptyIdsByTabId: { ...s.ptyIdsByTabId, [localId]: Object.values(next) }
    }
  })
}

async function seedIssuedUnbound(env: string, wt: string, hostTab: string, runtimeId = 'rt-1') {
  await deliver(
    env,
    makeSnapshot([readyRow(hostTab, LEAF_A, `h-${hostTab}`)], { worktree: wt, snapshotVersion: 1 }),
    runtimeId
  )
  unbindLeaf(hostTab, LEAF_A)
}

beforeEach(() => {
  vi.useFakeTimers()
  resetWebSessionTabsSyncTestState()
  catalog = []
  replaceRuntimeEnvironmentRevisions([])
  rpcHandler = () => err('terminal_not_found')
  savedApi = window.api
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...savedApi,
      runtimeEnvironments: {
        call: vi.fn(async (req: RpcReq) => rpcHandler(req))
      }
    }
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  resetWebSessionTabsSyncTestState()
  catalog = []
  replaceRuntimeEnvironmentRevisions([])
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.useRealTimers()
  Object.defineProperty(window, 'api', { configurable: true, value: savedApi })
})

it('waits 5s before retiring a host-closed quiet mirror on v1.4.257-v1.4.323, prunes a split leaf, and preserves sleeping records and local focus', async () => {
  const [env, wt] = ['env-older-quiet', 'repo::/wt-quiet']
  const closedLocalId = toWebTerminalSurfaceTabId('closed-tab')
  const paneKey = `${closedLocalId}:${LEAF_A}`
  registerHost(env, { appVersion: '1.4.323' })
  useAppStore.setState({
    activeWorktreeId: wt,
    activeTabId: 'local-tab',
    activeTabIdByWorktree: { [wt]: 'local-tab' },
    tabsByWorktree: {
      [wt]: [
        {
          id: 'local-tab',
          ptyId: 'local-pty',
          worktreeId: wt,
          title: 'Local',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    unifiedTabsByWorktree: {
      [wt]: [
        {
          id: 'local-tab',
          entityId: 'local-tab',
          groupId: 'g-local',
          worktreeId: wt,
          contentType: 'terminal',
          label: 'Local',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    groupsByWorktree: {
      [wt]: [{ id: 'g-local', worktreeId: wt, activeTabId: 'local-tab', tabOrder: ['local-tab'] }]
    },
    activeGroupIdByWorktree: { [wt]: 'g-local' },
    sleepingAgentSessionsByPaneKey: {
      [paneKey]: {
        paneKey,
        worktreeId: wt,
        agent: 'codex',
        providerSession: { key: 'session_id', id: 'sess-1' },
        prompt: 'done',
        state: 'done',
        capturedAt: 1,
        updatedAt: 1
      }
    }
  })
  await deliver(
    env,
    makeSnapshot(
      [
        readyRow('closed-tab', LEAF_A, 'h-closed', {
          paneKey: `closed-tab:${LEAF_A}`,
          state: 'done',
          agentType: 'codex',
          prompt: 'done',
          stateStartedAt: 1,
          stateHistory: [],
          updatedAt: 1
        }),
        readyRow('split-tab', LEAF_A, 'h-live'),
        readyRow('split-tab', LEAF_B, 'h-gone')
      ],
      { worktree: wt, snapshotVersion: 1 }
    )
  )
  unbindLeaf('closed-tab', LEAF_A)
  unbindLeaf('split-tab', LEAF_B)

  const quietFrame = makeSnapshot([readyRow('split-tab', LEAF_A, 'h-live')], {
    worktree: wt,
    snapshotVersion: 2
  })
  rpcHandler = (req) =>
    req.method === 'session.tabs.list' ? ok(quietFrame) : err('terminal_not_found')
  await deliver(env, quietFrame)

  await vi.advanceTimersByTimeAsync(DELAY_MS - 1)
  expect(tabIds(wt)).toContain(closedLocalId)
  expect(leafIdsOf('split-tab')).toEqual([LEAF_A, LEAF_B])

  await vi.advanceTimersByTimeAsync(1)
  expect(tabIds(wt)).toEqual(['local-tab', toWebTerminalSurfaceTabId('split-tab')])
  expect(leafIdsOf('split-tab')).toEqual([LEAF_A])
  expect(useAppStore.getState().agentStatusByPaneKey.has(paneKey)).toBe(false)
  expect(useAppStore.getState().sleepingAgentSessionsByPaneKey[paneKey]?.providerSession.id).toBe(
    'sess-1'
  )
  expect(useAppStore.getState().activeTabId).toBe('local-tab')
})

it('keeps an open mirror alive when the 5s recheck answers disconnected, connected, method_not_found, or an RPC error', async () => {
  const env = 'env-verdicts'
  registerHost(env, { appVersion: '1.4.300' })
  const frames = new Map<string, RuntimeMobileSessionTabsResult>()
  for (const name of ['closed', 'disconnected', 'connected', 'refused', 'error'] as const) {
    const wt = `repo::/wt-${name}`
    await seedIssuedUnbound(env, wt, `tab-${name}`)
    frames.set(wt, makeSnapshot([], { worktree: wt, snapshotVersion: 2 }))
  }
  let phase: 'first' | 'recheck' = 'first'
  rpcHandler = (req) => {
    if (req.method === 'session.tabs.list') {
      return ok(frames.get(wtParam(req))!)
    }
    if (phase === 'first') {
      return err('terminal_not_found')
    }
    const wt = String(req.params?.worktreeId ?? '')
    const name = wt.replace('repo::/wt-', '')
    if (name === 'closed') {
      return err('terminal_not_found')
    }
    if (name === 'disconnected' || name === 'connected') {
      return ok({
        terminal: {
          handle: `h-${name}`,
          tabId: `tab-${name}`,
          leafId: LEAF_A,
          ptyId: name === 'connected' ? 'pty-live' : null,
          connected: name === 'connected',
          worktreeId: wt
        }
      })
    }
    return err(name === 'refused' ? 'method_not_found' : 'runtime_unavailable')
  }
  for (const frame of frames.values()) {
    await deliver(env, frame)
  }
  phase = 'recheck'
  await vi.advanceTimersByTimeAsync(DELAY_MS)

  expect(tabIds('repo::/wt-closed')).toEqual([])
  expect(tabIds('repo::/wt-disconnected')).toEqual([toWebTerminalSurfaceTabId('tab-disconnected')])
  expect(tabIds('repo::/wt-connected')).toEqual([toWebTerminalSurfaceTabId('tab-connected')])
  expect(tabIds('repo::/wt-refused')).toEqual([toWebTerminalSurfaceTabId('tab-refused')])
  expect(tabIds('repo::/wt-error')).toEqual([toWebTerminalSurfaceTabId('tab-error')])
})

it('excludes v1.4.324+, dev builds with v1.4.324 capabilities, hosts below v1.4.257, and entries without a verified snapshot', async () => {
  const hosts: [string, string, HostOpts][] = [
    ['env-257', 'repo::/wt-257', { appVersion: '1.4.257' }],
    ['env-324', 'repo::/wt-324', { appVersion: '1.4.324' }],
    [
      'env-dev',
      'repo::/wt-dev',
      {
        appVersion: '1.4.214',
        capabilities: [
          TERMINAL_AGENT_ID_RUNTIME_CAPABILITY,
          AGENT_SESSION_CLOSE_LOST_SEND_RUNTIME_CAPABILITY
        ]
      }
    ],
    ['env-256', 'repo::/wt-256', { appVersion: '1.4.256' }],
    ['env-relayed', 'repo::/wt-relayed', { appVersion: '1.4.300', withoutSnapshot: true }]
  ]
  const frames = new Map<string, RuntimeMobileSessionTabsResult>()
  for (const [env, wt, opts] of hosts) {
    registerHost(env, opts)
    await seedIssuedUnbound(env, wt, `tab-${env}`)
    frames.set(env, makeSnapshot([], { worktree: wt, snapshotVersion: 2 }))
  }
  rpcHandler = (req) =>
    req.method === 'session.tabs.list' ? ok(frames.get(req.selector)!) : err('terminal_not_found')
  for (const [env] of hosts) {
    await deliver(env, frames.get(env)!)
  }
  await vi.advanceTimersByTimeAsync(DELAY_MS)

  expect(tabIds('repo::/wt-257')).toEqual([])
  for (const [, wt] of hosts.slice(1)) {
    expect(tabIds(wt)).toHaveLength(1)
  }
})

it('keys handle and absence evidence by runtimeId so host restarts stay isolated and unissued panes never fast-retire', async () => {
  const [env, envCtrl] = ['env-rt', 'env-rt-ctrl']
  const [wtUnissued, wtRestart, wtCtrl] = [
    'repo::/wt-unissued',
    'repo::/wt-restart',
    'repo::/wt-ctrl'
  ]
  registerHost(env, { runtimeId: 'rt-1', appVersion: '1.4.300', pairingRevision: 1 })
  registerHost(envCtrl, { runtimeId: 'rt-ctrl', appVersion: '1.4.300', pairingRevision: 1 })
  await seedIssuedUnbound(env, wtRestart, 'tab-restart', 'rt-1')
  await seedIssuedUnbound(envCtrl, wtCtrl, 'tab-ctrl', 'rt-ctrl')

  const unissuedId = toWebTerminalSurfaceTabId('tab-unissued')
  useAppStore.setState((s) => ({
    tabsByWorktree: {
      ...s.tabsByWorktree,
      [wtUnissued]: [
        {
          id: unissuedId,
          ptyId: null,
          worktreeId: wtUnissued,
          title: 'Restored',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      ...s.terminalLayoutsByTabId,
      [unissuedId]: {
        root: { type: 'leaf', leafId: LEAF_A },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
    }
  }))

  const quietCtrl = makeSnapshot([], { worktree: wtCtrl, snapshotVersion: 2 })
  const quietUnissued = makeSnapshot([], { worktree: wtUnissued, snapshotVersion: 2 })
  const quietRestart = makeSnapshot([], { worktree: wtRestart, snapshotVersion: 2 })
  const restartPostFrame = makeSnapshot([], {
    worktree: wtRestart,
    publicationEpoch: 'epoch-2',
    snapshotVersion: 1
  })
  let envRt = 'rt-1'
  rpcHandler = (req) => {
    const rt = req.selector === envCtrl ? 'rt-ctrl' : envRt
    if (req.method !== 'session.tabs.list') {
      return err('terminal_not_found', rt)
    }
    const wt = wtParam(req)
    if (wt === wtCtrl) {
      return ok(quietCtrl, rt)
    }
    if (wt === wtUnissued) {
      return ok(quietUnissued, rt)
    }
    return ok(envRt === 'rt-2' ? restartPostFrame : quietRestart, rt)
  }
  await deliver(env, quietUnissued, 'rt-1')
  await deliver(env, quietRestart, 'rt-1')
  await deliver(envCtrl, quietCtrl, 'rt-ctrl')

  envRt = 'rt-2'
  registerHost(env, { runtimeId: 'rt-2', appVersion: '1.4.300', pairingRevision: 1 })
  await deliver(env, restartPostFrame, 'rt-2')

  await vi.advanceTimersByTimeAsync(DELAY_MS)
  expect(tabIds(wtCtrl)).toEqual([])
  expect(tabIds(wtUnissued)).toEqual([unissuedId])
  expect(tabIds(wtRestart)).toEqual([toWebTerminalSurfaceTabId('tab-restart')])
})

it('cancels the pending 5s recheck when a newer frame arrives or worktree tracking is cleared', async () => {
  const env = 'env-cancel'
  const [wtQuiet, wtNewer, wtCleared] = [
    'repo::/wt-c-quiet',
    'repo::/wt-c-newer',
    'repo::/wt-c-cleared'
  ]
  registerHost(env, { appVersion: '1.4.300' })
  const frames = new Map<string, RuntimeMobileSessionTabsResult>()
  for (const [wt, tab] of [
    [wtQuiet, 'tab-quiet'],
    [wtNewer, 'tab-newer'],
    [wtCleared, 'tab-cleared']
  ] as const) {
    await seedIssuedUnbound(env, wt, tab)
    frames.set(wt, makeSnapshot([], { worktree: wt, snapshotVersion: 2 }))
  }
  rpcHandler = (req) =>
    req.method === 'session.tabs.list' ? ok(frames.get(wtParam(req))!) : err('terminal_not_found')
  for (const frame of frames.values()) {
    await deliver(env, frame)
  }

  await vi.advanceTimersByTimeAsync(2_000)
  await deliver(
    env,
    makeSnapshot([readyRow('tab-newer', LEAF_A, 'h-newer-2')], {
      worktree: wtNewer,
      snapshotVersion: 3
    })
  )
  clearWebSessionTabsTrackingForWorktree(env, wtCleared)

  await vi.advanceTimersByTimeAsync(DELAY_MS)
  expect(tabIds(wtQuiet)).toEqual([])
  expect(tabIds(wtCleared)).toEqual([toWebTerminalSurfaceTabId('tab-cleared')])
  expect(tabIds(wtNewer)).toEqual([toWebTerminalSurfaceTabId('tab-newer')])
  expect(
    useAppStore.getState().terminalLayoutsByTabId[toWebTerminalSurfaceTabId('tab-newer')]
      ?.ptyIdsByLeafId?.[LEAF_A]
  ).toBe(toRemoteRuntimePtyId('h-newer-2', env))
})

it('retires only a host-issued closed pane during the 5s refresh while keeping disconnected and never-issued sibling panes in the same workspace', async () => {
  const [env, wt] = ['env-p0-sibling', 'repo::/wt-p0-sibling']
  registerHost(env, { appVersion: '1.4.300' })
  await deliver(
    env,
    makeSnapshot([readyRow('tab-a', LEAF_A, 'h-a'), readyRow('tab-b', LEAF_A, 'h-b')], {
      worktree: wt,
      snapshotVersion: 1
    })
  )
  unbindLeaf('tab-a', LEAF_A)
  unbindLeaf('tab-b', LEAF_A)

  const tabCId = toWebTerminalSurfaceTabId('tab-c')
  useAppStore.setState((s) => ({
    tabsByWorktree: {
      ...s.tabsByWorktree,
      [wt]: [
        ...(s.tabsByWorktree[wt] ?? []),
        {
          id: tabCId,
          ptyId: null,
          worktreeId: wt,
          title: 'Never Issued',
          customTitle: null,
          color: null,
          sortOrder: 2,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      ...s.terminalLayoutsByTabId,
      [tabCId]: {
        root: { type: 'leaf', leafId: LEAF_A },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: {}
      }
    }
  }))

  const quietFrame = makeSnapshot([], { worktree: wt, snapshotVersion: 2 })
  let phase: 'first' | 'recheck' = 'first'
  rpcHandler = (req) => {
    if (req.method === 'session.tabs.list') {
      return ok(quietFrame)
    }
    if (phase === 'recheck' && req.params?.paneKey === `tab-b:${LEAF_A}`) {
      return ok({
        terminal: {
          handle: 'h-b',
          tabId: 'tab-b',
          leafId: LEAF_A,
          ptyId: null,
          connected: false,
          worktreeId: wt
        }
      })
    }
    return err('terminal_not_found')
  }
  await deliver(env, quietFrame)
  phase = 'recheck'
  await vi.advanceTimersByTimeAsync(DELAY_MS)

  expect(tabIds(wt)).toEqual([toWebTerminalSurfaceTabId('tab-b'), tabCId])
})

it('does not retire on a 0ms same-version snapshot replay and keeps the 5s recheck intact after a duplicate same-version updated frame', async () => {
  const [env, wt] = ['env-p0-replay', 'repo::/wt-p0-replay']
  registerHost(env, { appVersion: '1.4.300' })
  await seedIssuedUnbound(env, wt, 'tab-replay')

  const quietFrame = makeSnapshot([], { worktree: wt, snapshotVersion: 2 })
  rpcHandler = (req) =>
    req.method === 'session.tabs.list' ? ok(quietFrame) : err('terminal_not_found')
  await deliver(env, quietFrame)

  // Immediate same-version snapshot replay (as active-session-subscription.ts does on reconnect).
  acceptReplayedWebSessionTabsSnapshot(env, wt)
  await deliver(env, quietFrame)
  expect(tabIds(wt)).toEqual([toWebTerminalSurfaceTabId('tab-replay')])

  // Ordinary duplicate same-version updated frame rejected by decideWebSessionTabsSnapshot.
  await vi.advanceTimersByTimeAsync(1_000)
  await deliver(env, quietFrame)
  expect(tabIds(wt)).toEqual([toWebTerminalSurfaceTabId('tab-replay')])

  await vi.advanceTimersByTimeAsync(DELAY_MS - 1_001)
  expect(tabIds(wt)).toEqual([toWebTerminalSurfaceTabId('tab-replay')])

  await vi.advanceTimersByTimeAsync(1)
  expect(tabIds(wt)).toEqual([])
})

it('clears a bound terminal absence when a ready frame re-lists it so a later omission does not retire it on the first miss', async () => {
  const [env, wt] = ['env-p0-bound', 'repo::/wt-p0-bound']
  registerHost(env, { appVersion: '1.4.300', runtimeId: 'rt-1', pairingRevision: 1 })
  await deliver(
    env,
    makeSnapshot([readyRow('tab-d', LEAF_A, 'h-d')], { worktree: wt, snapshotVersion: 1 }),
    'rt-1'
  )

  rpcHandler = (req) => {
    if (req.method === 'terminal.list') {
      return ok(
        {
          terminals: [],
          totalCount: 0,
          truncated: false,
          hostScope: { hostIds: ['local'], omittedHostIds: [] }
        },
        'rt-1'
      )
    }
    return err('terminal_not_found', 'rt-1')
  }

  // First authoritative absence keeps bound tab D.
  await deliver(env, makeSnapshot([], { worktree: wt, snapshotVersion: 2 }), 'rt-1')
  expect(tabIds(wt)).toEqual([toWebTerminalSurfaceTabId('tab-d')])

  // Ready frame re-lists D and must clear the prior absence under the same key.
  await deliver(
    env,
    makeSnapshot([readyRow('tab-d', LEAF_A, 'h-d')], { worktree: wt, snapshotVersion: 3 }),
    'rt-1'
  )

  // Next omission is a fresh first absence, so D must remain alive.
  await deliver(env, makeSnapshot([], { worktree: wt, snapshotVersion: 4 }), 'rt-1')
  expect(tabIds(wt)).toEqual([toWebTerminalSurfaceTabId('tab-d')])
})

it('does not let a staggered sibling pane ride another pane 5s recheck after a 4999ms duplicate frame', async () => {
  const [env, wt] = ['env-p0-staggered', 'repo::/wt-p0-staggered']
  registerHost(env, { appVersion: '1.4.300' })
  await deliver(
    env,
    makeSnapshot([readyRow('tab-a', LEAF_A, 'h-a'), readyRow('tab-b', LEAF_A, 'h-b')], {
      worktree: wt,
      snapshotVersion: 1
    })
  )
  unbindLeaf('tab-a', LEAF_A)
  unbindLeaf('tab-b', LEAF_A)

  const quietFrame = makeSnapshot([], { worktree: wt, snapshotVersion: 2 })
  let bAnswersNotFound = false
  rpcHandler = (req) => {
    if (req.method === 'session.tabs.list') {
      return ok(quietFrame)
    }
    if (!bAnswersNotFound && req.params?.paneKey === `tab-b:${LEAF_A}`) {
      return ok({
        terminal: {
          handle: 'h-b',
          tabId: 'tab-b',
          leafId: LEAF_A,
          ptyId: null,
          connected: false,
          worktreeId: wt
        }
      })
    }
    return err('terminal_not_found')
  }

  // t=0: A gets first terminal_not_found (starts 5s timer); B answers disconnected (still open).
  await deliver(env, quietFrame)

  // t=4999ms: duplicate same-version updated frame arrives while B briefly answers terminal_not_found.
  await vi.advanceTimersByTimeAsync(DELAY_MS - 1)
  bAnswersNotFound = true
  await deliver(env, quietFrame)

  // t=5000ms: A's delayed recheck fires; only A may retire, never B (which only missed 1ms earlier).
  await vi.advanceTimersByTimeAsync(1)
  expect(tabIds(wt)).toEqual([toWebTerminalSurfaceTabId('tab-b')])
})

it('preserves the host-issued handle when a topology switch discards an in-flight confirmation so a later omission still retires', async () => {
  const [env, wt] = ['env-topo-discard', 'repo::/wt-topo-discard']
  const localId = toWebTerminalSurfaceTabId('tab-topo')
  registerHost(env, { appVersion: '1.4.300', runtimeId: 'rt-1' })
  await seedIssuedUnbound(env, wt, 'tab-topo', 'rt-1')
  useAppStore.setState({ activeTabIdByWorktree: { [wt]: localId } })

  const quietFrame = makeSnapshot([], { worktree: wt, snapshotVersion: 2 })
  const nextFrame = makeSnapshot([], { worktree: wt, snapshotVersion: 3 })
  let currentFrame = quietFrame
  let deferNextResolve = false
  let releaseResolve: ((response: RuntimeRpcResponse<unknown>) => void) | undefined

  rpcHandler = (req) => {
    if (req.method === 'session.tabs.list') {
      return ok(currentFrame, 'rt-1')
    }
    if (deferNextResolve) {
      deferNextResolve = false
      return new Promise((resolve) => {
        releaseResolve = resolve
      })
    }
    return err('terminal_not_found', 'rt-1')
  }

  await deliver(env, quietFrame, 'rt-1')
  deferNextResolve = true
  await vi.advanceTimersByTimeAsync(DELAY_MS)
  expect(releaseResolve).toBeDefined()

  // User switches activeTabId while the recheck's resolvePane RPC is in flight.
  useAppStore.setState({ activeTabIdByWorktree: { [wt]: 'other-tab' } })
  releaseResolve!(err('terminal_not_found', 'rt-1'))
  await vi.advanceTimersByTimeAsync(0)
  expect(tabIds(wt)).toEqual([localId])

  // A subsequent omission frame must still see the host-issued handle and retire after the delay.
  currentFrame = nextFrame
  await deliver(env, nextFrame, 'rt-1')
  await vi.advanceTimersByTimeAsync(DELAY_MS)
  expect(tabIds(wt)).toEqual([])
})

it('rejects a cross-runtime terminal.resolvePane reply during recheck and forwards expectedEnvironmentRuntimeId', async () => {
  const [env, wt] = ['env-cross-rt', 'repo::/wt-cross-rt']
  registerHost(env, { appVersion: '1.4.300', runtimeId: 'rt-1' })
  await seedIssuedUnbound(env, wt, 'tab-cross-rt', 'rt-1')

  const quietFrame = makeSnapshot([], { worktree: wt, snapshotVersion: 2 })
  let phase: 'first' | 'recheck' = 'first'
  let resolveExpectedRuntimeId: string | undefined

  rpcHandler = (req) => {
    if (req.method === 'session.tabs.list') {
      return ok(quietFrame, 'rt-1')
    }
    resolveExpectedRuntimeId = req.expectedEnvironmentRuntimeId
    return err('terminal_not_found', phase === 'first' ? 'rt-1' : 'rt-2')
  }

  await deliver(env, quietFrame, 'rt-1')
  phase = 'recheck'
  await vi.advanceTimersByTimeAsync(DELAY_MS)

  expect(resolveExpectedRuntimeId).toBe('rt-1')
  expect(tabIds(wt)).toEqual([toWebTerminalSurfaceTabId('tab-cross-rt')])
})
