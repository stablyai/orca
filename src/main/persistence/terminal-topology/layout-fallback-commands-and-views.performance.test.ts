// Scale contract (R2; guards #59747, #59787, #59764): at Jinjing's scale (3,925 worktrees,
// 366 repos, 8 partitions, 1,850 leaves), sliced command loads, pane admissions, and narrow
// window view saves/fences hit 0 whole-partition fallbacks, while legitimate whole-partition
// commands and >MAX_SLICED_WORKSPACES saves hit a bounded count.

import { beforeEach, describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  buildJinjingScaleProfile,
  JINJING_MAIN_OWNED_HOST_IDS,
  JINJING_SCALE
} from '../../../shared/workspace-layout/jinjing-scale.test-fixture'
import { workspaceKeys } from '../../../shared/workspace-layout/persistence/workspace-layout-load'
import {
  buildFreshSessionRefsForSession,
  cachedSessionRefsForSession,
  MAX_ADAPTIVE_SLICED_WORKSPACES
} from '../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import {
  readLayoutFallbackCounter,
  resetLayoutFallbackCounters
} from '../../../shared/workspace-layout/layout-fallback-counters'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../shared/workspace-layout/layout-owner-switch'
import { windowViewRecordOf } from '../../../shared/workspace-layout/persistence/window-view-record'
import {
  MAX_CACHED_SESSION_SLOTS,
  MAX_SLICED_WORKSPACES
} from '../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { LayoutCommand } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { applySingleWorkspaceBrowserLayout } from '../../runtime/browser/headless/serve-browser-single-workspace-layout'
import { withChatTabChanges } from '../../runtime/session-tabs/chat/agent-session-tab-layout'
import { buildRuntimeTerminalOrphanSession } from '../../runtime/terminal/adoption/runtime-terminal-orphan-session-adoption'
import { resolveSavedChatForkAnchor } from '../../runtime/terminal/launch/mobile-terminal-chat-fork-create'
import { collectPartitionedTabAndLeafIds } from '../../runtime/window-ownership/window-view-record-tab-leaf-partition'
import { fenceSplitWorkspaceViews } from '../../runtime/window-ownership/window-view-split-fence'
import { windowViewPatchForMain } from '../window-save-view'
import { applyChatTabBatchToSession } from './pane-admission/chat-tab-batch-admission'
import { applyRenamesToSession } from './pane-admission/pane-admission-renames'
import {
  admitPaneToSession,
  applyCommandToSession,
  withdrawPaneFromSession
} from './pane-admission/terminal-pane-admission'
import { moveTabAcrossPartitions } from './pane-moves/cross-partition-tab-move'
import { resolveWindowPaneDetach } from './pane-moves/window-pane-detach'

describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'Jinjing-scale command-load and window-view-save fallback counters',
  () => {
    const profile = buildJinjingScaleProfile()
    const localWts = profile.worktreesByHost.get(LOCAL_EXECUTION_HOST_ID)!
    const ssh1Wts = profile.worktreesByHost.get('ssh:target-1')!

    beforeEach(() => {
      resetLayoutFallbackCounters()
    })

    it('keeps common incremental commands and pane admissions at 0 whole-partition fallbacks', () => {
      expect(profile.leafCount).toBe(JINJING_SCALE.leaves)
      const ws = localWts[0]!
      const tabId = 'tab-local-0'
      const leafId = 'leaf-local-0'
      const groupId = 'grp-local-0'
      let session: WorkspaceSessionState = {
        ...profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!,
        terminalLayoutsByTabId: {
          ...profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!.terminalLayoutsByTabId,
          [tabId]: {
            ...profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!.terminalLayoutsByTabId[tabId]!,
            ptyIdsByLeafId: { [leafId]: 'pty-bound-1' }
          }
        }
      }

      // Warm session refs cache on local partition.
      const warm = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, {
        type: 'renameTab',
        workspace: ws,
        tabId,
        kind: 'custom',
        title: 'Warmup'
      })
      expect(warm.value.ok).toBe(true)
      session = warm.session!

      resetLayoutFallbackCounters()

      // Rename, create, reorder, split, closePane, closeTabs, releasePaneTerminal, sleep, wake, startPane, restartPane
      const steps: LayoutCommand[] = [
        {
          type: 'renameTab',
          workspace: ws,
          tabId,
          kind: 'custom',
          title: 'Renamed'
        },
        { type: 'renamePane', workspace: ws, tabId, leafId, title: 'Pane 1' },
        {
          type: 'createTerminalTab',
          workspace: ws,
          tabId: 'tab-cmd-extra',
          leafId: 'leaf-cmd-extra',
          groupId
        },
        {
          type: 'moveTab',
          workspace: ws,
          tabId: 'tab-cmd-extra',
          toGroupId: groupId,
          index: 0
        },
        {
          type: 'splitPane',
          workspace: ws,
          tabId,
          leafId,
          newLeafId: 'leaf-cmd-split',
          direction: 'vertical'
        },
        { type: 'closePane', workspace: ws, tabId, leafId: 'leaf-cmd-split' },
        { type: 'closeTabs', workspace: ws, tabIds: ['tab-cmd-extra'] },
        { type: 'releasePaneTerminal', workspace: ws, tabId, leafId, ptyId: 'pty-bound-1' },
        {
          type: 'sleep',
          workspace: ws,
          paneKeys: [`${tabId}:${leafId}`],
          records: [
            {
              paneKey: `${tabId}:${leafId}`,
              tabId,
              worktreeId: ws,
              agent: 'claude',
              providerSession: { key: 'session_id', id: 'cmd-sleep-1' },
              prompt: 'sleep',
              state: 'done',
              capturedAt: 1_700_000_000_000,
              updatedAt: 1_700_000_000_000
            }
          ],
          recordOnly: true
        },
        {
          type: 'wake',
          workspace: ws,
          paneKeys: [`${tabId}:${leafId}`],
          recordOnly: true
        },
        {
          type: 'startPane',
          workspace: ws,
          paneKey: `${tabId}:${leafId}`
        },
        {
          type: 'restartPane',
          workspace: ws,
          paneKey: `${tabId}:${leafId}`
        }
      ]

      for (const command of steps) {
        const res = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, session, command)
        expect(res.value, `command ${command.type} failed`).toMatchObject({ ok: true })
        if (res.session) {
          session = res.session
        }
      }

      // Pane admission + withdraw + batched chat tab open/close
      const admitted = admitPaneToSession(LOCAL_EXECUTION_HOST_ID, session, {
        type: 'splitPane',
        workspace: ws,
        tabId,
        leafId,
        newLeafId: 'leaf-admit-1',
        direction: 'horizontal'
      })
      expect(admitted.value).toBe('admitted')
      session = admitted.session!

      const withdrawn = withdrawPaneFromSession(LOCAL_EXECUTION_HOST_ID, session, {
        type: 'closePane',
        workspace: ws,
        tabId,
        leafId: 'leaf-admit-1'
      })
      expect(withdrawn.value).toBeNull()
      session = withdrawn.session!

      const chatBatch = applyChatTabBatchToSession(LOCAL_EXECUTION_HOST_ID, session, [
        {
          worktreeId: ws,
          initialIds: { workspace: ws, tabIds: ['chat-tab-1'], leafIds: [], groupIds: [groupId] },
          nextCommand: () => ({
            type: 'openAgentSessionTab',
            workspace: ws,
            tabId: 'chat-tab-1',
            sessionId: 'sess-1',
            agent: 'claude',
            groupId
          })
        }
      ])
      expect(chatBatch.value).toEqual([])

      expect(readLayoutFallbackCounter('command_load.unsliced_command')).toBe(0)
      expect(readLayoutFallbackCounter('command_load.slice_fallback')).toBe(0)
      expect(readLayoutFallbackCounter('pane_admission.slice_fallback')).toBe(0)
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)
    })

    it('bounds legitimate whole-partition command loads and unconditional whole-load callers', () => {
      const localSession = profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const ssh1Session = profile.sessionsByHost.get('ssh:target-1')!
      const ws = localWts[0]!
      const tabId = 'tab-local-0'
      const leafId = 'leaf-local-0'

      // 1. setDefaultTabsApplied is now sliced -> 0 command_load.unsliced_command
      applyCommandToSession(LOCAL_EXECUTION_HOST_ID, localSession, {
        type: 'setDefaultTabsApplied',
        workspace: ws
      })
      expect(readLayoutFallbackCounter('command_load.unsliced_command')).toBe(0)
      expect(readLayoutFallbackCounter('command_load.slice_fallback')).toBe(0)

      // 2. Sliced command type on legacy tombstone session -> 1 command_load.slice_fallback
      resetLayoutFallbackCounters()
      const tombstoneSession: WorkspaceSessionState = {
        ...localSession,
        terminalSurfaceTombstonesByPaneKey: {
          'tab-old:leaf-old': {
            worktreeId: ws,
            parentTabId: 'tab-old',
            leafId: 'leaf-old',
            ptyId: 'pty-old',
            incarnationId: 'inc-old',
            retiredAt: 1_700_000_000_000
          }
        }
      }
      applyCommandToSession(LOCAL_EXECUTION_HOST_ID, tombstoneSession, {
        type: 'renameTab',
        workspace: ws,
        tabId,
        kind: 'custom',
        title: 'Tombstone Rename'
      })
      expect(readLayoutFallbackCounter('command_load.slice_fallback')).toBe(1)

      // 3. Pane admission on legacy tombstone session -> 1 pane_admission.slice_fallback
      resetLayoutFallbackCounters()
      admitPaneToSession(LOCAL_EXECUTION_HOST_ID, tombstoneSession, {
        type: 'splitPane',
        workspace: ws,
        tabId,
        leafId,
        newLeafId: 'leaf-tomb-split',
        direction: 'vertical'
      })
      expect(readLayoutFallbackCounter('pane_admission.slice_fallback')).toBe(1)

      // 4. applyRenamesToSession -> 0 on clean session (sliced), 1 on tombstone fallback
      resetLayoutFallbackCounters()
      applyRenamesToSession(LOCAL_EXECUTION_HOST_ID, localSession, [
        { type: 'renameTab', workspace: ws, tabId, kind: 'custom', title: 'Batch Renamed' }
      ])
      expect(readLayoutFallbackCounter('batch_rename.whole_partition_load')).toBe(0)
      applyRenamesToSession(LOCAL_EXECUTION_HOST_ID, tombstoneSession, [
        { type: 'renameTab', workspace: ws, tabId, kind: 'custom', title: 'Batch Renamed Tomb' }
      ])
      expect(readLayoutFallbackCounter('batch_rename.whole_partition_load')).toBe(1)

      // 5. moveTabAcrossPartitions -> 0 on clean sessions (sliced), 1 on tombstone fallback
      resetLayoutFallbackCounters()
      moveTabAcrossPartitions(
        { hostId: LOCAL_EXECUTION_HOST_ID, session: localSession },
        { hostId: 'ssh:target-1', session: ssh1Session },
        {
          type: 'moveTabToWorkspace',
          workspace: ws,
          toWorkspace: ssh1Wts[0]!,
          tabs: [{ tabId, newTabId: 'tab-moved-1', newEntityId: 'tab-moved-1' }],
          groupId: 'grp-ssh_target-1-0'
        }
      )
      expect(readLayoutFallbackCounter('cross_partition_move.whole_partition_load')).toBe(0)
      moveTabAcrossPartitions(
        { hostId: LOCAL_EXECUTION_HOST_ID, session: tombstoneSession },
        { hostId: 'ssh:target-1', session: ssh1Session },
        {
          type: 'moveTabToWorkspace',
          workspace: ws,
          toWorkspace: ssh1Wts[0]!,
          tabs: [{ tabId, newTabId: 'tab-moved-2', newEntityId: 'tab-moved-2' }],
          groupId: 'grp-ssh_target-1-0'
        }
      )
      expect(readLayoutFallbackCounter('cross_partition_move.whole_partition_load')).toBe(1)

      // 6. resolveWindowPaneDetach -> 0 on clean session (sliced), 1 on tombstone fallback
      resetLayoutFallbackCounters()
      resolveWindowPaneDetach(
        [{ hostId: LOCAL_EXECUTION_HOST_ID, session: localSession }],
        [LOCAL_EXECUTION_HOST_ID],
        {
          type: 'movePaneToNewTab',
          workspace: ws,
          tabId,
          leafId,
          windowDetach: { ptyId: null }
        }
      )
      expect(readLayoutFallbackCounter('window_pane_detach.whole_partition_load')).toBe(0)
      resolveWindowPaneDetach(
        [{ hostId: LOCAL_EXECUTION_HOST_ID, session: tombstoneSession }],
        [LOCAL_EXECUTION_HOST_ID],
        {
          type: 'movePaneToNewTab',
          workspace: ws,
          tabId,
          leafId,
          windowDetach: { ptyId: null }
        }
      )
      expect(readLayoutFallbackCounter('window_pane_detach.whole_partition_load')).toBe(1)

      // 7. withChatTabChanges -> 1 chat_tab_changes.whole_partition_load (switch-off caller only)
      resetLayoutFallbackCounters()
      withChatTabChanges(LOCAL_EXECUTION_HOST_ID, localSession, ws, [
        { open: { sessionId: 'chat-s1', agent: 'claude', tabId: 'chat-t1' } }
      ])
      expect(readLayoutFallbackCounter('chat_tab_changes.whole_partition_load')).toBe(1)

      // 8. resolveSavedChatForkAnchor: 0 when rowId absent, 1 whole load when resolving a saved row
      resetLayoutFallbackCounters()
      expect(resolveSavedChatForkAnchor(localSession, ws, undefined)).toEqual({})
      expect(readLayoutFallbackCounter('chat_fork_anchor.whole_partition_load')).toBe(0)
      resolveSavedChatForkAnchor(localSession, ws, tabId)
      expect(readLayoutFallbackCounter('chat_fork_anchor.whole_partition_load')).toBe(1)

      // 9. buildRuntimeTerminalOrphanSession -> 1 orphan_adoption.whole_partition_load
      resetLayoutFallbackCounters()
      buildRuntimeTerminalOrphanSession({
        hostId: LOCAL_EXECUTION_HOST_ID,
        session: localSession,
        sessionWorktreeId: ws,
        worktreeId: ws,
        request: { worktree: ws, expectedTopologyRevision: 0, claims: [] },
        validated: [],
        topologyTabsById: new Map(),
        topologyGroups: [],
        getDisplayTitle: () => null
      })
      expect(readLayoutFallbackCounter('orphan_adoption.whole_partition_load')).toBe(1)

      // 10. applySingleWorkspaceBrowserLayout: 0 on clean workspace, 1 on unplaced terminal row
      resetLayoutFallbackCounters()
      applySingleWorkspaceBrowserLayout(
        LOCAL_EXECUTION_HOST_ID,
        localSession,
        ws,
        { type: 'renameTab', workspace: ws, tabId, kind: 'custom', title: 'Clean Serve' },
        1_700_000_000_000
      )
      expect(readLayoutFallbackCounter('serve_browser_layout.whole_partition_fallback')).toBe(0)

      const unplacedSession: WorkspaceSessionState = {
        ...localSession,
        tabsByWorktree: {
          ...localSession.tabsByWorktree,
          [ws]: [
            ...localSession.tabsByWorktree[ws]!,
            { ...localSession.tabsByWorktree[ws]![0]!, id: 'tab-unplaced-orphan' }
          ]
        }
      }
      applySingleWorkspaceBrowserLayout(
        LOCAL_EXECUTION_HOST_ID,
        unplacedSession,
        ws,
        { type: 'renameTab', workspace: ws, tabId, kind: 'custom', title: 'Fallback Serve' },
        1_700_000_000_000
      )
      expect(readLayoutFallbackCounter('serve_browser_layout.whole_partition_fallback')).toBe(1)
    })

    it('keeps narrow window view saves and fences at 0 fallbacks and bounds >MAX_SLICED_WORKSPACES fallbacks', () => {
      const localSession = profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const ws = localWts[0]!
      const tabId = 'tab-local-0'
      const groupId = 'grp-local-0'

      // Warm session refs cache.
      const narrowView = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, localSession, [ws])
      resetLayoutFallbackCounters()

      // 1. Narrow view record build, save, partition IDs fence, and split-workspace fence -> 0 fallbacks
      const narrowBuilt = windowViewRecordOf(LOCAL_EXECUTION_HOST_ID, localSession, [ws])
      expect(narrowBuilt.workspaces).toEqual([ws])

      windowViewPatchForMain(localSession, {}, LOCAL_EXECUTION_HOST_ID, narrowView)

      collectPartitionedTabAndLeafIds(
        localSession,
        {
          workspaces: [ws],
          panes: { [tabId]: { activeLeafId: 'leaf-local-0', expandedLeafId: null } }
        },
        (key) => key === ws,
        LOCAL_EXECUTION_HOST_ID
      )

      fenceSplitWorkspaceViews(
        localSession,
        narrowView,
        { workspaces: [] },
        LOCAL_EXECUTION_HOST_ID,
        'window-popout-1',
        () => ({ kind: 'groups', groupIds: new Set([groupId]) })
      )

      expect(readLayoutFallbackCounter('window_view_record.whole_loader_load')).toBe(0)
      expect(readLayoutFallbackCounter('window_view_save.whole_partition_load')).toBe(0)
      expect(readLayoutFallbackCounter('window_view_fence.partition_ids_whole_load')).toBe(0)
      expect(readLayoutFallbackCounter('window_view_fence.split_whole_load')).toBe(0)

      // 2. 65 workspaces (> MAX_SLICED_WORKSPACES) stays sliced under adaptive cap for view record/save/fence,
      //    while > MAX_ADAPTIVE_SLICED_WORKSPACES (513) triggers bounded whole loads (1 each).
      resetLayoutFallbackCounters()
      const adaptiveWorkspaces = localWts.slice(0, MAX_SLICED_WORKSPACES + 1)
      const adaptiveView = windowViewRecordOf(
        LOCAL_EXECUTION_HOST_ID,
        localSession,
        adaptiveWorkspaces
      )
      windowViewPatchForMain(localSession, {}, LOCAL_EXECUTION_HOST_ID, adaptiveView)
      collectPartitionedTabAndLeafIds(
        localSession,
        {
          workspaces: adaptiveWorkspaces,
          panes: { [tabId]: { activeLeafId: 'leaf-local-0', expandedLeafId: null } }
        },
        (key) => key === ws,
        LOCAL_EXECUTION_HOST_ID
      )
      expect(readLayoutFallbackCounter('window_view_record.whole_loader_load')).toBe(0)
      expect(readLayoutFallbackCounter('window_view_save.whole_partition_load')).toBe(0)
      expect(readLayoutFallbackCounter('window_view_fence.partition_ids_whole_load')).toBe(0)

      resetLayoutFallbackCounters()
      const overflowWorkspaces = localWts.slice(0, MAX_ADAPTIVE_SLICED_WORKSPACES + 1)
      const overflowView = windowViewRecordOf(
        LOCAL_EXECUTION_HOST_ID,
        localSession,
        overflowWorkspaces
      )
      expect(readLayoutFallbackCounter('window_view_record.whole_loader_load')).toBe(1)

      resetLayoutFallbackCounters()
      // Fresh session clone ensures a cold saved-partition cache so the >512 narrowing whole load is tracked.
      const coldLocalSession = { ...localSession }
      windowViewPatchForMain(coldLocalSession, {}, LOCAL_EXECUTION_HOST_ID, overflowView)
      expect(readLayoutFallbackCounter('window_view_save.whole_partition_load')).toBe(0)
      expect(readLayoutFallbackCounter('saved_partition.whole_load')).toBe(1)

      resetLayoutFallbackCounters()
      collectPartitionedTabAndLeafIds(
        localSession,
        {
          workspaces: overflowWorkspaces,
          panes: { [tabId]: { activeLeafId: 'leaf-local-0', expandedLeafId: null } }
        },
        (key) => key === ws,
        LOCAL_EXECUTION_HOST_ID
      )
      expect(readLayoutFallbackCounter('window_view_fence.partition_ids_whole_load')).toBe(1)

      resetLayoutFallbackCounters()
      fenceSplitWorkspaceViews(
        localSession,
        adaptiveView,
        { workspaces: [] },
        LOCAL_EXECUTION_HOST_ID,
        'window-popout-1',
        () => ({ kind: 'groups', groupIds: new Set([groupId]) })
      )
      expect(readLayoutFallbackCounter('window_view_fence.split_whole_load')).toBe(1)
    })

    it('keeps alternating commands across partitions at 0 session_refs_cache full scans', () => {
      const populatedHosts = JINJING_MAIN_OWNED_HOST_IDS.filter(
        (hostId) => Object.keys(profile.sessionsByHost.get(hostId)!.tabsByWorktree).length > 0
      )
      expect(populatedHosts.length).toBeGreaterThanOrEqual(4)
      const sessions = new Map(
        populatedHosts.map((hostId) => [hostId, profile.sessionsByHost.get(hostId)!])
      )
      const safeHost = (hostId: string): string => hostId.replace(/[^a-zA-Z0-9_-]/g, '_')

      // Warm every populated partition once.
      for (const hostId of populatedHosts) {
        const ws = profile.worktreesByHost.get(hostId)![0]!
        const res = applyCommandToSession(hostId, sessions.get(hostId)!, {
          type: 'renameTab',
          workspace: ws,
          tabId: `tab-${safeHost(hostId)}-0`,
          kind: 'custom',
          title: `Warm ${hostId}`
        })
        expect(res.value).toMatchObject({ ok: true })
        sessions.set(hostId, res.session!)
      }
      resetLayoutFallbackCounters()

      // Interleave mutating commands across all populated partitions (local + SSH).
      for (let round = 0; round < 4; round += 1) {
        for (const hostId of populatedHosts) {
          const ws = profile.worktreesByHost.get(hostId)![0]!
          const res = applyCommandToSession(hostId, sessions.get(hostId)!, {
            type: 'renameTab',
            workspace: ws,
            tabId: `tab-${safeHost(hostId)}-0`,
            kind: 'custom',
            title: `Round ${round} ${hostId}`
          })
          expect(res.value).toMatchObject({ ok: true })
          sessions.set(hostId, res.session!)
        }
      }
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)
      expect(readLayoutFallbackCounter('command_load.slice_fallback')).toBe(0)
    })

    it('matches full recompute across interleaved multi-partition mutations including large partitions and membership changes', () => {
      const assertMatchesFresh = (
        session: WorkspaceSessionState,
        hostId: ExecutionHostId
      ): void => {
        const cached = cachedSessionRefsForSession(session, hostId)
        const fresh = buildFreshSessionRefsForSession(session)
        expect(cached).not.toBeNull()
        expect(fresh).not.toBeNull()
        expect(cached!.keys()).toEqual(workspaceKeys(session))
        expect([...cached!.refs.keys()].sort()).toEqual([...fresh!.keys()].sort())
        for (const key of fresh!.keys()) {
          expect([...(cached!.refs.get(key) ?? [])].sort()).toEqual([...fresh!.get(key)!].sort())
        }
      }

      // Full Jinjing-scale partitions (local + ssh:target-1) plus a small partition (ssh:target-2).
      const partitions: {
        hostId: ExecutionHostId
        ws: string
        session: WorkspaceSessionState
        safe: string
      }[] = [
        {
          hostId: LOCAL_EXECUTION_HOST_ID,
          ws: localWts[0]!,
          session: profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!,
          safe: 'local'
        },
        {
          hostId: 'ssh:target-1',
          ws: ssh1Wts[0]!,
          session: profile.sessionsByHost.get('ssh:target-1')!,
          safe: 'ssh_target-1'
        },
        {
          hostId: 'ssh:target-2',
          ws: profile.worktreesByHost.get('ssh:target-2')![0]!,
          session: profile.sessionsByHost.get('ssh:target-2')!,
          safe: 'ssh_target-2'
        }
      ]

      // Warm all 3 partitions.
      for (const p of partitions) {
        const res = applyCommandToSession(p.hostId, p.session, {
          type: 'renameTab',
          workspace: p.ws,
          tabId: `tab-${p.safe}-0`,
          kind: 'custom',
          title: 'Oracle Warm'
        })
        expect(res.value).toMatchObject({ ok: true })
        p.session = res.session!
        assertMatchesFresh(p.session, p.hostId)
      }
      resetLayoutFallbackCounters()

      // Interleave create + close (including closing a workspace's sole tab -> membership change).
      for (const p of partitions) {
        const created = applyCommandToSession(p.hostId, p.session, {
          type: 'createTerminalTab',
          workspace: p.ws,
          tabId: `tab-${p.safe}-extra`,
          leafId: `leaf-${p.safe}-extra`,
          groupId: `grp-${p.safe}-0`
        })
        expect(created.value).toMatchObject({ ok: true })
        p.session = created.session!
        assertMatchesFresh(p.session, p.hostId)
      }
      for (const p of partitions) {
        const closed = applyCommandToSession(p.hostId, p.session, {
          type: 'closeTabs',
          workspace: p.ws,
          tabIds: [`tab-${p.safe}-extra`, `tab-${p.safe}-0`]
        })
        expect(closed.value).toMatchObject({ ok: true })
        p.session = closed.session!
        assertMatchesFresh(p.session, p.hostId)
      }
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)

      // Same-maps layout-only replacement (no lineage) still matches full recompute.
      const localP = partitions[0]!
      const nextLocalTab = 'tab-local-1'
      const sameMapsLayoutUpdate: WorkspaceSessionState = {
        ...localP.session,
        terminalLayoutsByTabId: {
          ...localP.session.terminalLayoutsByTabId,
          [nextLocalTab]: {
            ...localP.session.terminalLayoutsByTabId[nextLocalTab]!,
            ptyIdsByLeafId: { 'leaf-local-1': 'pty-same-maps-1' }
          }
        }
      }
      assertMatchesFresh(sameMapsLayoutUpdate, LOCAL_EXECUTION_HOST_ID)
    })

    it('reuses a partition slot on unannotated replacements without evicting other partitions and bounds LRU by partition id', () => {
      const baseLocal = profile.sessionsByHost.get(LOCAL_EXECUTION_HOST_ID)!
      const ssh1Session = profile.sessionsByHost.get('ssh:target-1')!

      // Warm ssh:target-1 and local.
      applyCommandToSession('ssh:target-1', ssh1Session, {
        type: 'renameTab',
        workspace: ssh1Wts[0]!,
        tabId: 'tab-ssh_target-1-0',
        kind: 'custom',
        title: 'Warm SSH1'
      })
      const initialLocalRefs = cachedSessionRefsForSession(baseLocal, LOCAL_EXECUTION_HOST_ID)?.refs
      expect(initialLocalRefs).toBeDefined()

      // Replace local 20 times (> MAX_CACHED_SESSION_SLOTS) with brand-new tabsByWorktree maps and no lineage.
      let latestLocal = baseLocal
      for (let i = 0; i < MAX_CACHED_SESSION_SLOTS + 4; i += 1) {
        latestLocal = {
          ...baseLocal,
          tabsByWorktree: { ...baseLocal.tabsByWorktree }
        }
        const res = applyCommandToSession(LOCAL_EXECUTION_HOST_ID, latestLocal, {
          type: 'renameTab',
          workspace: localWts[0]!,
          tabId: 'tab-local-0',
          kind: 'custom',
          title: `Unannotated ${i}`
        })
        expect(res.value).toMatchObject({ ok: true })
      }
      // Local reused its own partition slot in place instead of spawning stale slots.
      expect(cachedSessionRefsForSession(latestLocal, LOCAL_EXECUTION_HOST_ID)?.refs).toBe(
        initialLocalRefs
      )

      // ssh:target-1 must still be hot (0 full scans), not evicted by local's unannotated writes.
      resetLayoutFallbackCounters()
      const sshAfter = applyCommandToSession('ssh:target-1', ssh1Session, {
        type: 'renameTab',
        workspace: ssh1Wts[0]!,
        tabId: 'tab-ssh_target-1-0',
        kind: 'custom',
        title: 'Still Warm SSH1'
      })
      expect(sshAfter.value).toMatchObject({ ok: true })
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)

      // Loading > MAX_CACHED_SESSION_SLOTS distinct partition ids evicts only the oldest partition.
      const distinctPartitions: ExecutionHostId[] = [
        LOCAL_EXECUTION_HOST_ID,
        ...Array.from(
          { length: MAX_CACHED_SESSION_SLOTS },
          (_, idx): ExecutionHostId => `ssh:lru-slot-${idx}`
        )
      ]
      for (const hostId of distinctPartitions) {
        applyCommandToSession(hostId, baseLocal, {
          type: 'renameTab',
          workspace: localWts[0]!,
          tabId: 'tab-local-0',
          kind: 'custom',
          title: `Fill ${hostId}`
        })
      }
      resetLayoutFallbackCounters()
      // The 16 most-recent partitions hit with 0 full scans; the oldest evicted partition triggers 1 full scan.
      for (let i = 1; i < distinctPartitions.length; i += 1) {
        applyCommandToSession(distinctPartitions[i]!, baseLocal, {
          type: 'renameTab',
          workspace: localWts[0]!,
          tabId: 'tab-local-0',
          kind: 'custom',
          title: 'Warm Partition Hit'
        })
      }
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(0)
      applyCommandToSession(distinctPartitions[0]!, baseLocal, {
        type: 'renameTab',
        workspace: localWts[0]!,
        tabId: 'tab-local-0',
        kind: 'custom',
        title: 'Evicted Partition Miss'
      })
      expect(readLayoutFallbackCounter('session_refs_cache.full_scan')).toBe(1)
    })
  }
)
