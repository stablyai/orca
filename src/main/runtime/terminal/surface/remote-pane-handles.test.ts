import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  applyWorkspaceLayoutRecordChange,
  diffPublishedLayouts,
  indexPublishedLayout,
  joinPublishedLayout,
  splitPublishedLayout
} from '../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { PaneStartStatuses } from './pane-start-statuses'
import {
  projectRemoteWorkspaceLayout,
  RemoteShownLayouts,
  verifyRemoteShownAgainstFullRecompute,
  type RemotePaneHandleResolution
} from './remote-pane-handles'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
vi.mock('./layout-cache-oracle-gate', () => ({
  isMainLayoutCacheOracleEnabled: () => true
}))

const WS_A = 'repo-1::/ws-a'
const WS_B = 'repo-1::/ws-b'
const TAB_A = 'tab-a'
const TAB_B = 'tab-b'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_2 = '22222222-2222-4222-8222-222222222222'
const LEAF_3 = '33333333-3333-4333-8333-333333333333'

function makeSession(opts: {
  pty1?: string
  pty2?: string
  pty3?: string
  includeB?: boolean
}): WorkspaceSessionState {
  const base = getDefaultWorkspaceSession()
  return {
    ...base,
    tabsByWorktree: {
      [WS_A]: [
        {
          id: TAB_A,
          ptyId: opts.pty1 ?? null,
          worktreeId: WS_A,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ],
      ...(opts.includeB
        ? {
            [WS_B]: [
              {
                id: TAB_B,
                ptyId: opts.pty3 ?? null,
                worktreeId: WS_B,
                title: 'Terminal B',
                customTitle: null,
                color: null,
                sortOrder: 0,
                createdAt: 2
              }
            ]
          }
        : {})
    },
    terminalLayoutsByTabId: {
      [TAB_A]: {
        root: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', leafId: LEAF_1 },
          second: { type: 'leaf', leafId: LEAF_2 }
        },
        activeLeafId: LEAF_1,
        expandedLeafId: null,
        ptyIdsByLeafId: {
          ...(opts.pty1 ? { [LEAF_1]: opts.pty1 } : {}),
          ...(opts.pty2 ? { [LEAF_2]: opts.pty2 } : {})
        }
      },
      ...(opts.includeB
        ? {
            [TAB_B]: {
              root: { type: 'leaf', leafId: LEAF_3 },
              activeLeafId: LEAF_3,
              expandedLeafId: null,
              ptyIdsByLeafId: opts.pty3 ? { [LEAF_3]: opts.pty3 } : {}
            }
          }
        : {})
    }
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

function foldFrames(
  snapshot: { key: string; layout: PublishedWorkspaceLayout }[],
  frames: WorkspaceLayoutStreamEvent[]
): Map<string, PublishedWorkspaceLayout> {
  const map = new Map(snapshot.map(({ key, layout }) => [key, layout]))
  for (const frame of frames) {
    if (frame.type === 'records') {
      for (const change of frame.workspaces) {
        const next = applyWorkspaceLayoutRecordChange(map.get(change.key), change)
        if (next) {
          map.set(change.key, next)
        } else {
          map.delete(change.key)
        }
      }
    } else if (frame.type === 'removed') {
      map.delete(frame.key)
    } else {
      map.set(frame.key, frame.layout)
    }
  }
  return map
}

describe('PublishedPane.terminalHandle record codec', () => {
  it('places terminalHandle in PublishedPaneBinding (not PublishedTreePane) and round-trips cleanly', () => {
    const base: PublishedWorkspaceLayout = {
      worktreeId: WS_A,
      groups: [{ id: 'g-1', tabIds: [TAB_A] }],
      tabs: [
        {
          id: TAB_A,
          kind: 'terminal',
          entityId: TAB_A,
          executionHostId: 'local',
          createdAt: 1,
          customTitle: null,
          color: null,
          terminal: {
            root: { type: 'leaf', leafId: LEAF_1 },
            panes: [{ leafId: LEAF_1, ptyId: 'pty-1', status: 'starting' }]
          }
        }
      ],
      editorFiles: [],
      browserTabs: []
    }
    const ready: PublishedWorkspaceLayout = {
      ...base,
      tabs: [
        {
          ...base.tabs[0]!,
          terminal: {
            ...base.tabs[0]!.terminal!,
            panes: [{ leafId: LEAF_1, ptyId: 'pty-1', terminalHandle: 'term_live_1' }]
          }
        }
      ]
    }
    const split = splitPublishedLayout(ready)
    expect(split.paneTrees[0]!.panes[0]).not.toHaveProperty('terminalHandle')
    expect(split.bindings).toEqual([
      { leafId: LEAF_1, ptyId: 'pty-1', terminalHandle: 'term_live_1' }
    ])
    expect(joinPublishedLayout(split)).toEqual(ready)

    const diff = diffPublishedLayouts(
      WS_A,
      indexPublishedLayout(base),
      indexPublishedLayout(ready),
      ready
    )
    expect(diff).toEqual({
      key: WS_A,
      change: 'records',
      bindings: {
        set: [{ leafId: LEAF_1, ptyId: 'pty-1', terminalHandle: 'term_live_1' }]
      }
    })
    expect(applyWorkspaceLayoutRecordChange(base, diff!)).toEqual(ready)
  })
})

describe('WorkspaceLayoutStream.subscribeRemote + full-recompute oracle', () => {
  it('emits starting before handle registers, gapless records on registration/change/exit, and keeps local subscribers free of terminalHandle', async () => {
    {
      let currentSession = makeSession({
        pty1: 'pty-1',
        pty2: 'pty-2',
        pty3: 'pty-3',
        includeB: true
      })
      const sessionListeners = new Set<(hostId: 'local' | null) => void>()
      const writeSession = (next: WorkspaceSessionState): void => {
        currentSession = next
        for (const listener of sessionListeners) {
          listener('local')
        }
      }
      const resolutions = new Map<string, RemotePaneHandleResolution>([
        ['pty-1', { kind: 'ready', handle: 'term_1' }],
        ['pty-2', { kind: 'starting' }],
        ['pty-3', { kind: 'ready', handle: 'term_3' }]
      ])
      const paneStatuses = new PaneStartStatuses((paneKey) => stream.markLiveTitlesDirty(paneKey))
      const resolveHandle = (ptyId: string): RemotePaneHandleResolution =>
        resolutions.get(ptyId) ?? { kind: 'starting' }

      const stream = new WorkspaceLayoutStream({
        store: () => ({
          getWorkspaceSession: () => currentSession,
          getWorkspaceSessionHostIds: () => ['local'],
          onWorkspaceSessionWritten: (listener) => {
            sessionListeners.add(listener)
            return () => sessionListeners.delete(listener)
          }
        }),
        homeHostId: () => 'local',
        liveTitle: () => null,
        paneStartFact: (paneKey, binding) => paneStatuses.get(paneKey, binding),
        remoteTerminalHandle: resolveHandle
      })

      const localEvents: WorkspaceLayoutStreamEvent[] = []
      const windowEvents: WorkspaceLayoutStreamEvent[] = []
      const remoteEvents: WorkspaceLayoutStreamEvent[] = []
      const localSub = stream.subscribe((event) => localEvents.push(event))
      const windowSub = stream.subscribeForWindow({
        windowKey: 'main',
        shareOf: () => ({ kind: 'all' }),
        onEvent: (event) => windowEvents.push(event)
      })
      const remoteSub = stream.subscribeRemote((event) => remoteEvents.push(event))

      // Local and window snapshots have NO terminalHandle and NO synthesized starting status.
      const localWsA = localSub.snapshot.find((e) => e.key === WS_A)!.layout
      expect(localWsA.tabs[0]!.terminal!.panes).toEqual([
        { leafId: LEAF_1, ptyId: 'pty-1' },
        { leafId: LEAF_2, ptyId: 'pty-2' }
      ])
      const windowWsA = windowSub.snapshot.find((e) => e.key === WS_A)!.layout
      expect(windowWsA.tabs[0]!.terminal!.panes).toEqual([
        { leafId: LEAF_1, ptyId: 'pty-1' },
        { leafId: LEAF_2, ptyId: 'pty-2' }
      ])

      // Remote snapshot attaches live handle and marks pending bound pty as starting.
      const remoteWsA = remoteSub.snapshot.find((e) => e.key === WS_A)!.layout
      expect(remoteWsA.tabs[0]!.terminal!.panes).toEqual([
        { leafId: LEAF_1, ptyId: 'pty-1', terminalHandle: 'term_1' },
        { leafId: LEAF_2, ptyId: 'pty-2', status: 'starting' }
      ])

      // 1. pty-2 handle registers -> follow-up records frame delivers terminalHandle with gapless seq; window receives nothing.
      const windowCountBefore = windowEvents.length
      resolutions.set('pty-2', { kind: 'ready', handle: 'term_2' })
      stream.markRemoteHandlesDirty('pty-2')
      await flushMicrotasks()
      expect(windowEvents.length).toBe(windowCountBefore)
      expect(remoteEvents).toHaveLength(1)
      expect(remoteEvents[0]).toEqual({
        type: 'records',
        epoch: remoteSub.epoch,
        seq: remoteSub.seq + 1,
        workspaces: [
          {
            key: WS_A,
            change: 'records',
            bindings: { set: [{ leafId: LEAF_2, ptyId: 'pty-2', terminalHandle: 'term_2' }] }
          }
        ]
      })

      // 2. Explicit sleeping status takes precedence over terminalHandle.
      paneStatuses.set(`${TAB_A}:${LEAF_1}`, { status: 'sleeping' })
      await flushMicrotasks()
      const afterSleep = foldFrames(remoteSub.snapshot, remoteEvents).get(WS_A)!
      expect(afterSleep.tabs[0]!.terminal!.panes[0]).toEqual({
        leafId: LEAF_1,
        ptyId: 'pty-1',
        status: 'sleeping'
      })

      // 3. Clearing sleeping status restores terminalHandle.
      paneStatuses.clear(`${TAB_A}:${LEAF_1}`)
      await flushMicrotasks()
      const afterWake = foldFrames(remoteSub.snapshot, remoteEvents).get(WS_A)!
      expect(afterWake.tabs[0]!.terminal!.panes[0]).toEqual({
        leafId: LEAF_1,
        ptyId: 'pty-1',
        terminalHandle: 'term_1'
      })

      // 4. Handle replacement updates terminalHandle in place.
      resolutions.set('pty-1', { kind: 'ready', handle: 'term_1_rebound' })
      stream.markRemoteHandlesDirty('pty-1')
      await flushMicrotasks()
      const afterRebind = foldFrames(remoteSub.snapshot, remoteEvents).get(WS_A)!
      expect(afterRebind.tabs[0]!.terminal!.panes[0]).toEqual({
        leafId: LEAF_1,
        ptyId: 'pty-1',
        terminalHandle: 'term_1_rebound'
      })

      // 5. Certified exit removes terminalHandle without fabricating status: 'starting'.
      resolutions.set('pty-2', { kind: 'none' })
      stream.markRemoteHandlesDirty('pty-2')
      await flushMicrotasks()
      const afterExit = foldFrames(remoteSub.snapshot, remoteEvents).get(WS_A)!
      expect(afterExit.tabs[0]!.terminal!.panes[1]).toEqual({
        leafId: LEAF_2,
        ptyId: 'pty-2'
      })

      // 6. Local window ownership change keeps remote seq strictly gapless.
      stream.publishOwnerChange([workspaceIdentityOf('local', WS_A)])
      // 7. Removing workspace B removes it from remote view too.
      writeSession(makeSession({ pty1: 'pty-1', pty2: 'pty-2', includeB: false }))
      await flushMicrotasks()

      // Verify strict gapless seq monotonicity on both remote and raw local listeners.
      const checkGapless = (startSeq: number, events: WorkspaceLayoutStreamEvent[]): void => {
        let prev = startSeq
        for (const event of events) {
          expect(event.type).toBe('records')
          expect(event.seq).toBe(prev + 1)
          prev = event.seq!
        }
      }
      checkGapless(remoteSub.seq, remoteEvents)
      checkGapless(localSub.seq, localEvents)

      // Full-recompute oracle check: folded remote stream equals full recompute of canonical stream + resolver.
      const foldedLocal = foldFrames(localSub.snapshot, localEvents)
      const foldedRemote = foldFrames(remoteSub.snapshot, remoteEvents)
      const oracleRemote = new Map(
        [...foldedLocal].map(([key, layout]) => [
          key,
          projectRemoteWorkspaceLayout(layout, resolveHandle)
        ])
      )
      expect([...foldedRemote.entries()]).toEqual([...oracleRemote.entries()])

      // Direct RemoteShownLayouts oracle check.
      const directCache = new RemoteShownLayouts()
      const shownMap = new Map([...foldedLocal].map(([key, layout]) => [key, { layout }]))
      directCache.syncFromShown(shownMap, resolveHandle)
      expect(() =>
        verifyRemoteShownAgainstFullRecompute(
          directCache.readEntries(),
          shownMap,
          resolveHandle,
          'final'
        )
      ).not.toThrow()

      remoteSub.unsubscribe()
      windowSub.unsubscribe()
      localSub.unsubscribe()
    }
  })
})
