// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it } from 'vitest'
import { AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { moveTabToNewWindow } from '@/lib/workspace/ownership/tab-window-moves'
import { workspaceRefForRenderer } from '@/lib/workspace/ownership/window-ownership-snapshot-queries'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mirrorWebRuntimeTabMove } from '../../web-session-tabs-sync/placement/web-runtime-tab-move-mirror'
import { applyWebSessionTabsSnapshot } from '../../web-session-tabs-sync/snapshots/snapshot-api'
import {
  ENV,
  LEAF_ID,
  makeSnapshot,
  NOW,
  resetWebSessionTabsSyncTestState,
  WT
} from '../../web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { createWebRuntimeSessionTerminalResult } from '../creation/web-runtime-terminal-create-operation'
import { settleWebRuntimeTerminalPlacement } from './web-runtime-terminal-placement-settlement'
import {
  clearWebSessionTerminalPlacementsForWorktree,
  currentWebSessionTerminalUserMoveSeq,
  noteWebSessionTerminalUserMove,
  recordWebSessionTerminalPlacement,
  webTerminalMirroredTabId
} from './web-session-terminal-placement'

const HOST_ID = toRuntimeExecutionHostId(ENV)

const leaf = (groupId: string): TabGroupLayoutNode => ({ type: 'leaf', groupId })
const split = (first: TabGroupLayoutNode, second: TabGroupLayoutNode): TabGroupLayoutNode => ({
  type: 'split',
  direction: 'horizontal',
  first,
  second,
  ratio: 0.5
})
const group = (id: string, ...t: string[]) => ({ id, activeTabId: t[0] ?? null, tabOrder: t })
const surface = (id: string, isActive = false): RuntimeMobileSessionTerminalClientTab => ({
  type: 'terminal',
  id: `${id}::${LEAF_ID}`,
  title: id,
  parentTabId: id,
  leafId: LEAF_ID,
  isActive,
  status: 'ready',
  terminal: `term-${id}`
})
const apply = (snapshot: RuntimeMobileSessionTabsResult) =>
  useAppStore.setState(applyWebSessionTabsSnapshot(useAppStore.getState(), snapshot, ENV, NOW))
const tabGroupOf = (id: string) =>
  useAppStore.getState().unifiedTabsByWorktree[WT]?.find((tab) => tab.id === id)?.groupId
const groupOrderOf = (id: string) =>
  useAppStore.getState().groupsByWorktree[WT]?.find((candidate) => candidate.id === id)?.tabOrder
const ok = (result: unknown) => ({ id: '1', ok: true, result, _meta: { runtimeId: ENV } })

let savedApi: typeof window.api
beforeEach(() => {
  savedApi = window.api
})
afterEach(() => {
  resetWebSessionTabsSyncTestState()
  clearWebSessionTerminalPlacementsForWorktree(ENV, WT)
  setFrameDrawnServerWorkspaces(ENV, new Set())
  useAppStore.setState(useAppStore.getInitialState(), true)
  Object.assign(window, { api: savedApi })
})

it('keeps early-snapshot placement repair and prevents post-split snap-back', () => {
  Object.assign(window, {
    api: { ...window.api, runtimeEnvironments: { call: async () => ok({ moved: true }) } }
  })
  const wt = makeWorktree({ id: WT, repoId: 'repo', path: '/worktree', hostId: HOST_ID })
  useAppStore.setState({ worktreesByRepo: { repo: [wt] } })
  const tNew = webTerminalMirroredTabId('t-new')
  const tabs = [surface('t0', true), surface('t1'), surface('t-new')]
  const groups = [group('G0', 't0', 't-new'), group('G2', 't1')]
  const applyHost = (snapshotVersion: number) =>
    apply(makeSnapshot(tabs, { snapshotVersion, activeGroupId: 'G0', tabGroups: groups }))

  apply(
    makeSnapshot([surface('t0', true), surface('t1')], {
      activeGroupId: 'G0',
      tabGroups: [group('G0', 't0'), group('G2', 't1')],
      tabGroupLayout: split(leaf('G0'), leaf('G2'))
    })
  )
  applyHost(2)
  recordWebSessionTerminalPlacement({
    environmentId: ENV,
    worktreeId: WT,
    hostTabId: 't-new',
    groupId: 'G2'
  })
  applyHost(3)
  expect(tabGroupOf(tNew)).toBe('G2')

  const splitDrop = { worktreeId: WT, groupId: 'G2', splitDirection: 'right' as const }
  useAppStore.getState().dropUnifiedTab(tNew, splitDrop)
  const splitId = tabGroupOf(tNew) ?? ''
  mirrorWebRuntimeTabMove({
    kind: 'split',
    worktreeId: WT,
    tabId: tNew,
    targetGroupId: 'G2',
    splitDirection: 'right'
  })

  applyHost(4)
  expect(tabGroupOf(tNew)).toBe(splitId)
  expect(groupOrderOf('G2')).toEqual([webTerminalMirroredTabId('t1')])
  expect(groupOrderOf(splitId)).toEqual([tNew])
  expect(useAppStore.getState().layoutByWorktree[WT]).toEqual({
    ...split(leaf('G0'), split(leaf('G2'), leaf(splitId))),
    ratio: 0.333
  })
})

it('skips frame-drawn settlement snap-back after a user move', async () => {
  const t0 = webTerminalMirroredTabId('t0')
  const tNew = webTerminalMirroredTabId('t-new')
  const splitLayout = split(leaf('G1'), leaf('G2'))
  apply(
    makeSnapshot([surface('t0'), surface('t-new', true)], {
      activeGroupId: 'G2',
      tabGroups: [group('G1', 't0'), group('G2', 't-new')],
      tabGroupLayout: splitLayout
    })
  )
  setFrameDrawnServerWorkspaces(ENV, new Set([WT]))

  const seq1 = currentWebSessionTerminalUserMoveSeq()
  noteWebSessionTerminalUserMove(WT, tNew)
  await settleWebRuntimeTerminalPlacement(ENV, WT, 't-new', {
    groupId: 'G1',
    afterTabId: t0,
    activate: true,
    createMoveSeq: seq1
  })
  expect(tabGroupOf(tNew)).toBe('G2')
  expect(groupOrderOf('G1')).toEqual([t0])
  expect(groupOrderOf('G2')).toEqual([tNew])
  expect(useAppStore.getState().layoutByWorktree[WT]).toEqual(splitLayout)
})

it('keeps a popped-out agent terminal out of targetGroupId after ensure', async () => {
  type RpcCall = { method: string; params?: Record<string, unknown> }
  const hostTabId = 't-resume'
  const hostGroupByTab = new Map<string, string>()
  const runtimeCall = async ({ method }: RpcCall) => {
    if (method === 'window.claim') {
      hostGroupByTab.set(hostTabId, 'G_POPOUT')
    }
    return ok({ ok: true, windowKey: 'win-2' })
  }
  const envCall = async ({ method, params }: RpcCall) => {
    if (method === 'status.get') {
      return ok({
        runtimeId: ENV,
        runtimeProtocolVersion: 3,
        minCompatibleRuntimeClientVersion: 2,
        hostPlatform: 'linux',
        graphStatus: 'ready',
        capabilities: [AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY]
      })
    }
    if (method === 'terminal.ensureAgentSession') {
      hostGroupByTab.set(hostTabId, 'G0')
      const workspace = workspaceRefForRenderer(WT, HOST_ID)
      await moveTabToNewWindow(workspace, webTerminalMirroredTabId(hostTabId))
      return ok({ terminal: { tabId: hostTabId, paneKey: `${hostTabId}:${LEAF_ID}` } })
    }
    if (method === 'session.tabs.move' && typeof params?.targetGroupId === 'string') {
      hostGroupByTab.set(String(params.tabId), params.targetGroupId)
      return ok({ moved: true })
    }
    if (method === 'session.tabs.list') {
      const target = hostGroupByTab.get(hostTabId) ?? 'G0'
      const tabGroups = [group(target, hostTabId)]
      return ok(makeSnapshot([surface(hostTabId, true)], { activeGroupId: target, tabGroups }))
    }
    return ok({ ok: true })
  }
  Object.assign(window, {
    api: { ...window.api, runtime: { call: runtimeCall }, runtimeEnvironments: { call: envCall } }
  })

  await createWebRuntimeSessionTerminalResult({
    environmentId: ENV,
    worktreeId: WT,
    targetGroupId: 'G1',
    launchAgent: 'claude',
    agentSessionKind: 'resume',
    providerSession: { key: 'session_id', id: 'sess-1' },
    activate: false,
    selectWorktree: false
  })
  expect(hostGroupByTab.get(hostTabId)).toBe('G_POPOUT')
  expect(tabGroupOf(webTerminalMirroredTabId(hostTabId))).toBe('G_POPOUT')
})
