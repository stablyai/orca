// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it } from 'vitest'
import { AGENT_SESSION_HOST_AUTHORITY_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeMobileSessionTerminalClientTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab, TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { moveTabToNewWindow } from '@/lib/workspace/ownership/tab-window-moves'
import { workspaceRefForRenderer } from '@/lib/workspace/ownership/window-ownership-snapshot-queries'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setFrameDrawnServerWorkspaces } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { mirrorWebRuntimeTabMove } from '../../web-session-tabs-sync/placement/web-runtime-tab-move-mirror'
import { applyWebSessionTabsSnapshot } from '../../web-session-tabs-sync/snapshots/snapshot-api'
import { clearWebSessionTabsTrackingForEnvironment } from '../../web-session-tabs-sync/tracking/tracking-lifecycle'
import { createWebRuntimeSessionTerminalResult } from '../creation/web-runtime-terminal-create-operation'
import { settleWebRuntimeTerminalPlacement } from './web-runtime-terminal-placement-settlement'
import {
  clearWebSessionTerminalPlacementsForWorktree,
  currentWebSessionTerminalUserMoveSeq,
  noteWebSessionTerminalUserMove,
  recordWebSessionTerminalPlacement,
  webTerminalMirroredTabId
} from './web-session-terminal-placement'

const ENV = 'env-snapback'
const WT = 'repo::/snapback'
const LEAF = '11111111-1111-4111-8111-111111111111'
const NOW = 1_700_000_000_000
const HOST_ID = toRuntimeExecutionHostId(ENV)

const leaf = (groupId: string): TabGroupLayoutNode => ({ type: 'leaf', groupId })
const split = (first: TabGroupLayoutNode, second: TabGroupLayoutNode): TabGroupLayoutNode => ({
  type: 'split',
  direction: 'horizontal',
  first,
  second,
  ratio: 0.5
})
const surface = (id: string, isActive = false): RuntimeMobileSessionTerminalClientTab => ({
  type: 'terminal',
  id: `${id}::${LEAF}`,
  title: id,
  parentTabId: id,
  leafId: LEAF,
  isActive,
  status: 'ready',
  terminal: `term-${id}`
})
const snap = (
  tabs: RuntimeMobileSessionTabsResult['tabs'],
  tabGroups: RuntimeMobileSessionTabsResult['tabGroups'],
  snapshotVersion: number,
  tabGroupLayout?: TabGroupLayoutNode
): RuntimeMobileSessionTabsResult => ({
  worktree: WT,
  publicationEpoch: 'epoch-1',
  snapshotVersion,
  activeGroupId: tabGroups?.[0]?.id ?? null,
  activeTabId: tabs[0]?.id ?? null,
  activeTabType: 'terminal',
  tabGroups,
  ...(tabGroupLayout ? { tabGroupLayout } : {}),
  tabs
})
const tabGroupOf = (id: string) =>
  useAppStore.getState().unifiedTabsByWorktree[WT]?.find((tab) => tab.id === id)?.groupId
const groupOrderOf = (id: string) =>
  useAppStore.getState().groupsByWorktree[WT]?.find((group) => group.id === id)?.tabOrder
const ok = (result: unknown, runtimeId = ENV) => ({
  id: '1',
  ok: true,
  result,
  _meta: { runtimeId }
})

let savedApi: typeof window.api
beforeEach(() => {
  savedApi = window.api
})
afterEach(() => {
  clearWebSessionTabsTrackingForEnvironment(ENV)
  clearWebSessionTerminalPlacementsForWorktree(ENV, WT)
  setFrameDrawnServerWorkspaces(ENV, new Set())
  useAppStore.setState(useAppStore.getInitialState(), true)
  Object.assign(window, { api: savedApi })
})

it('keeps early-snapshot placement repair and prevents post-split snap-back', async () => {
  let resolveMirror!: () => void
  const mirrorDone = new Promise<void>((resolve) => {
    resolveMirror = resolve
  })
  Object.assign(window, {
    api: {
      ...window.api,
      runtimeEnvironments: {
        call: async () => {
          resolveMirror()
          return ok({ moved: true })
        }
      }
    }
  })
  const wt = makeWorktree({ id: WT, repoId: 'repo', path: '/snapback', hostId: HOST_ID })
  useAppStore.setState({ worktreesByRepo: { repo: [wt] } })
  const apply = (snapshot: RuntimeMobileSessionTabsResult) =>
    useAppStore.setState(applyWebSessionTabsSnapshot(useAppStore.getState(), snapshot, ENV, NOW))
  const tNew = toWebTerminalSurfaceTabId('t-new')
  const tabsWithNew = [surface('t0', true), surface('t1'), surface('t-new')]
  const hostGroups = [
    { id: 'G0', activeTabId: 't0', tabOrder: ['t0', 't-new'] },
    { id: 'G2', activeTabId: 't1', tabOrder: ['t1'] }
  ]

  apply(
    snap(
      [surface('t0', true), surface('t1')],
      [
        { id: 'G0', activeTabId: 't0', tabOrder: ['t0'] },
        { id: 'G2', activeTabId: 't1', tabOrder: ['t1'] }
      ],
      1,
      split(leaf('G0'), leaf('G2'))
    )
  )
  apply(snap(tabsWithNew, hostGroups, 2))
  expect(tabGroupOf(tNew)).toBe('G0')
  recordWebSessionTerminalPlacement({
    environmentId: ENV,
    worktreeId: WT,
    hostTabId: 't-new',
    groupId: 'G2'
  })
  apply(snap(tabsWithNew, hostGroups, 3))
  expect(tabGroupOf(tNew)).toBe('G2')

  const splitDrop = { worktreeId: WT, groupId: 'G2', splitDirection: 'right' as const }
  expect(useAppStore.getState().dropUnifiedTab(tNew, splitDrop)).toBe(true)
  const splitId = tabGroupOf(tNew) ?? ''
  expect(splitId).not.toBe('')
  expect(splitId).not.toBe('G2')
  mirrorWebRuntimeTabMove({
    kind: 'split',
    worktreeId: WT,
    tabId: tNew,
    targetGroupId: 'G2',
    splitDirection: 'right'
  })
  await mirrorDone

  apply(snap(tabsWithNew, hostGroups, 4))
  expect(tabGroupOf(tNew)).toBe(splitId)
  expect(groupOrderOf(splitId)).toEqual([tNew])
  expect(useAppStore.getState().layoutByWorktree[WT]).toEqual(
    split(leaf('G0'), split(leaf('G2'), leaf(splitId)))
  )
})

it('skips frame-drawn settlement snap-back after a move and honors resumes', async () => {
  const t0 = toWebTerminalSurfaceTabId('t0')
  const tNew = toWebTerminalSurfaceTabId('t-new')
  const makeTab = (id: string, groupId: string): Tab => ({
    id,
    entityId: id,
    groupId,
    worktreeId: WT,
    executionHostId: HOST_ID,
    contentType: 'terminal',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: NOW
  })
  const splitLayout = split(leaf('G1'), leaf('G2'))
  setFrameDrawnServerWorkspaces(ENV, new Set([WT]))
  useAppStore.setState({
    activeWorktreeId: WT,
    activeGroupIdByWorktree: { [WT]: 'G2' },
    unifiedTabsByWorktree: { [WT]: [makeTab(t0, 'G1'), makeTab(tNew, 'G2')] },
    groupsByWorktree: {
      [WT]: [
        { id: 'G1', worktreeId: WT, activeTabId: t0, tabOrder: [t0], recentTabIds: [t0] },
        { id: 'G2', worktreeId: WT, activeTabId: tNew, tabOrder: [tNew], recentTabIds: [tNew] }
      ]
    },
    layoutByWorktree: { [WT]: splitLayout }
  })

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

  const seq2 = currentWebSessionTerminalUserMoveSeq()
  await settleWebRuntimeTerminalPlacement(ENV, WT, 't-new', {
    groupId: 'G1',
    activate: false,
    createMoveSeq: seq2
  })
  expect(tabGroupOf(tNew)).toBe('G1')
  expect(groupOrderOf('G1')).toEqual([t0, tNew])
})

it('keeps a popped-out agent terminal out of targetGroupId after ensure', async () => {
  type RpcCall = { method: string; params?: Record<string, unknown> }
  const hostTabId = 't-resume'
  const hostGroupByTab = new Map<string, string>([['t0', 'G1']])
  let version = 0
  Object.assign(window, {
    api: {
      ...window.api,
      runtime: {
        call: async ({ method }: RpcCall) => {
          if (method === 'window.claim') {
            hostGroupByTab.set(hostTabId, 'G_POPOUT')
          }
          return ok({ ok: true, windowKey: 'win-2' }, 'local')
        }
      },
      runtimeEnvironments: {
        call: async ({ method, params }: RpcCall) => {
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
            await moveTabToNewWindow(
              workspaceRefForRenderer(WT, HOST_ID),
              webTerminalMirroredTabId(hostTabId)
            )
            return ok({ terminal: { tabId: hostTabId, paneKey: `${hostTabId}:${LEAF}` } })
          }
          if (
            method === 'session.tabs.move' &&
            typeof params?.tabId === 'string' &&
            typeof params.targetGroupId === 'string'
          ) {
            hostGroupByTab.set(params.tabId, params.targetGroupId)
            return ok({ moved: true })
          }
          if (method === 'session.tabs.list') {
            const group = hostGroupByTab.get(hostTabId) ?? 'G0'
            const groups =
              group === 'G1'
                ? [{ id: 'G1', activeTabId: 't0', tabOrder: ['t0', hostTabId] }]
                : [
                    { id: 'G1', activeTabId: 't0', tabOrder: ['t0'] },
                    { id: group, activeTabId: hostTabId, tabOrder: [hostTabId] }
                  ]
            return ok(snap([surface('t0', true), surface(hostTabId)], groups, ++version))
          }
          return ok({ ok: true })
        }
      }
    }
  })

  const created = await createWebRuntimeSessionTerminalResult({
    environmentId: ENV,
    worktreeId: WT,
    targetGroupId: 'G1',
    launchAgent: 'claude',
    agentSessionKind: 'resume',
    providerSession: { key: 'session_id', id: 'sess-1' },
    activate: false,
    selectWorktree: false
  })
  expect(created.outcome.status).toBe('created')
  expect(hostGroupByTab.get(hostTabId)).toBe('G_POPOUT')
  expect(tabGroupOf(webTerminalMirroredTabId(hostTabId))).toBe('G_POPOUT')
})
