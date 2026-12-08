import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionEntriesPatch } from '../../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import { windowWrittenWorkspaces } from '../../../persistence/window-session-written-workspaces'
import { partitionHoldsWorktree } from '../../workspaces/session-hosts/twin-repo-session-host'
import { StructuredConversationLabelChanges } from './structured-conversation-label-changes'

describe('StructuredConversationLabelChanges twin-repo reroute scoping', () => {
  it('catches twin-repo reroutes from claim-only worktreeKeyed fields reported by windowWrittenWorkspaces', () => {
    const REMOTE_1 = 'ssh:remote-1' as const
    const makeChatTab = (worktreeId: string, entityId: string, customLabel: string) => ({
      id: `ut-${entityId}`,
      entityId,
      worktreeId,
      contentType: 'agent-session' as const,
      label: entityId,
      color: null,
      groupId: `g-${entityId}`,
      sortOrder: 0,
      createdAt: 1,
      customLabel
    })

    const sessions = new Map<string, WorkspaceSessionState>([
      [
        LOCAL_EXECUTION_HOST_ID,
        {
          ...getDefaultWorkspaceSession(),
          tabsByWorktree: {},
          unifiedTabs: {
            'wt-twin': [makeChatTab('wt-twin', 'chat-twin', 'Local Twin')]
          }
        }
      ],
      [
        REMOTE_1,
        {
          ...getDefaultWorkspaceSession(),
          tabsByWorktree: {},
          unifiedTabs: {}
        }
      ]
    ])

    // Twin-repo routing driven by partitionHoldsWorktree (remote wins over local when both hold it).
    const resolveHost = (workspaceId: string) =>
      partitionHoldsWorktree(sessions.get(REMOTE_1), workspaceId)
        ? REMOTE_1
        : LOCAL_EXECUTION_HOST_ID
    const makeTracker = () => {
      const store = {
        getWorkspaceSession: (hostId: string) => sessions.get(hostId),
        getAllWorkspaceSessionPartitionIds: () => [LOCAL_EXECUTION_HOST_ID, REMOTE_1]
      }
      const tracker = new StructuredConversationLabelChanges(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fake implements only the RuntimeStore methods read by StructuredConversationLabelChanges.
        store as never,
        resolveHost
      )
      tracker.seed('wt-twin')
      return tracker
    }

    const scoped = makeTracker()
    const unscoped = makeTracker()

    // Adding only activeTabTypeByWorktree['wt-twin'] to ssh:remote-1 changes partitionHoldsWorktree
    // and must reroute wt-twin and clear the local alias on both scoped and full paths.
    const beforeClaim = sessions.get(REMOTE_1)!
    const claimPatch: WorkspaceSessionPatch = {
      activeTabTypeByWorktree: { ...beforeClaim.activeTabTypeByWorktree, 'wt-twin': 'terminal' }
    }
    const claimEntries: WorkspaceSessionEntriesPatch = {
      fields: {},
      entries: { activeTabTypeByWorktree: { set: { 'wt-twin': 'terminal' }, remove: [] } }
    }
    const claimScope = windowWrittenWorkspaces(beforeClaim, claimPatch, new Map(), claimEntries)
    expect(claimScope?.workspaces.has('wt-twin')).toBe(true)
    sessions.set(REMOTE_1, { ...beforeClaim, ...claimPatch })

    const scopedClaim = scoped.reconcile(REMOTE_1, false, claimScope?.workspaces, claimScope?.refs)
    const unscopedClaim = unscoped.reconcile(REMOTE_1, false)
    expect(scopedClaim).toEqual(unscopedClaim)
    expect(scopedClaim.get('wt-twin')?.get('chat-twin')).toBeNull()

    // A subsequent local rename must not emit on either tracker since wt-twin now routes to ssh:remote-1.
    const localBeforeRename = sessions.get(LOCAL_EXECUTION_HOST_ID)!
    sessions.set(LOCAL_EXECUTION_HOST_ID, {
      ...localBeforeRename,
      unifiedTabs: {
        ...localBeforeRename.unifiedTabs,
        'wt-twin': [makeChatTab('wt-twin', 'chat-twin', 'Local Renamed')]
      }
    })
    expect(scoped.reconcile(LOCAL_EXECUTION_HOST_ID, false, new Set(['wt-twin']))).toEqual(
      unscoped.reconcile(LOCAL_EXECUTION_HOST_ID, false)
    )
    expect(scoped.aliasesFor('wt-twin')?.get('chat-twin')).toBeUndefined()

    // Updating an already-present key does not change key presence and stays empty in writtenWorkspaces.
    const beforeUpdate = sessions.get(REMOTE_1)!
    const updatePatch: WorkspaceSessionPatch = {
      activeTabTypeByWorktree: { ...beforeUpdate.activeTabTypeByWorktree, 'wt-twin': 'editor' }
    }
    const updateScope = windowWrittenWorkspaces(beforeUpdate, updatePatch, new Map(), {
      fields: {},
      entries: { activeTabTypeByWorktree: { set: { 'wt-twin': 'editor' }, remove: [] } }
    })
    expect(updateScope?.workspaces.size).toBe(0)
    sessions.set(REMOTE_1, { ...beforeUpdate, ...updatePatch })

    // Removing the last key from activeTabTypeByWorktree reroutes wt-twin back to local and restores its alias.
    const beforeRelease = sessions.get(REMOTE_1)!
    const releasePatch: WorkspaceSessionPatch = { activeTabTypeByWorktree: {} }
    const releaseScope = windowWrittenWorkspaces(beforeRelease, releasePatch, new Map(), {
      fields: {},
      entries: { activeTabTypeByWorktree: { set: {}, remove: ['wt-twin'] } }
    })
    expect(releaseScope?.workspaces.has('wt-twin')).toBe(true)
    sessions.set(REMOTE_1, { ...beforeRelease, ...releasePatch })

    const scopedRelease = scoped.reconcile(
      REMOTE_1,
      false,
      releaseScope?.workspaces,
      releaseScope?.refs
    )
    const unscopedRelease = unscoped.reconcile(REMOTE_1, false)
    expect(scopedRelease).toEqual(unscopedRelease)
    expect(scopedRelease.get('wt-twin')?.get('chat-twin')).toBe('Local Renamed')

    // Sweep every other claim-only worktreeKeyed field (view/carried entries, layout touched, and whole fallback).
    const claimFieldCases: readonly {
      field: keyof WorkspaceSessionState
      value: unknown
      layout?: boolean
    }[] = [
      { field: 'activeFileIdByWorktree', value: 'file-1' },
      { field: 'activeBrowserTabIdByWorktree', value: 'browser-1' },
      { field: 'activeTabIdByWorktree', value: 'tab-1' },
      { field: 'lastVisitedAtByWorktreeId', value: 123 },
      { field: 'tabListChangedAtByWorktree', value: 456 },
      { field: 'clientHostedBrowserPagesByWorktree', value: [], layout: true },
      { field: 'defaultTerminalTabsAppliedByWorktreeId', value: true, layout: true }
    ]
    for (const { field, value, layout } of claimFieldCases) {
      const before = sessions.get(REMOTE_1)!
      const patch: WorkspaceSessionPatch = { [field]: { 'wt-twin': value } }
      const touched = layout ? new Map([[field, new Set(['wt-twin'])]]) : new Map()
      const entries: WorkspaceSessionEntriesPatch | undefined = layout
        ? undefined
        : { fields: {}, entries: { [field]: { set: { 'wt-twin': value }, remove: [] } } }
      const addedScope = windowWrittenWorkspaces(before, patch, touched, entries)
      expect(addedScope?.workspaces.has('wt-twin'), `add ${field}`).toBe(true)
      if (!layout) {
        // Whole-field non-entries write diffs against `before` and scopes to the claimed workspace.
        expect(
          windowWrittenWorkspaces(before, patch, new Map(), undefined)?.workspaces.has('wt-twin'),
          `whole ${field}`
        ).toBe(true)
      }
      sessions.set(REMOTE_1, { ...before, ...patch })
      expect(
        scoped.reconcile(REMOTE_1, false, addedScope?.workspaces, addedScope?.refs),
        `scoped add ${field}`
      ).toEqual(unscoped.reconcile(REMOTE_1, false))

      const afterAdd = sessions.get(REMOTE_1)!
      const clearPatch: WorkspaceSessionPatch = { [field]: {} }
      const clearEntries: WorkspaceSessionEntriesPatch | undefined = layout
        ? undefined
        : { fields: {}, entries: { [field]: { set: {}, remove: ['wt-twin'] } } }
      const removedScope = windowWrittenWorkspaces(afterAdd, clearPatch, touched, clearEntries)
      expect(removedScope?.workspaces.has('wt-twin'), `remove ${field}`).toBe(true)
      sessions.set(REMOTE_1, { ...afterAdd, ...clearPatch })
      expect(
        scoped.reconcile(REMOTE_1, false, removedScope?.workspaces, removedScope?.refs),
        `scoped remove ${field}`
      ).toEqual(unscoped.reconcile(REMOTE_1, false))
    }
  })
})
