import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getDefaultPersistedState } from '../../shared/topo-profiles/constants'
import { toRemoteRuntimePtyId } from '../../shared/remote-runtime/remote-runtime-pty-id'
import { personWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../shared/workspace/identity/teammate-view-owner-name'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  applyWorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatch
} from '../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { windowSessionWrite, withoutTeammateWorkspaces } from './window-session-write'

const NOW = 1_700_000_000_000
const OWN = folderWorkspaceKey('own-1')
const VIEW = personWorkspaceKey({ folderWorkspaceId: 'home-1', botId: 'bot-1', accountId: 'mate' })
const VIEW_OWNER = teammateViewOwner(VIEW)

function baseSession(): WorkspaceSessionState {
  const defaults = getDefaultPersistedState('/tmp/home').workspaceSession
  return {
    ...defaults,
    activeRepoId: null,
    activeWorktreeId: OWN,
    activeWorkspaceKey: OWN,
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activeTabId: 'own-tab',
    tabsByWorktree: {
      [OWN]: [
        {
          id: 'own-tab',
          ptyId: 'own-pty',
          worktreeId: OWN,
          title: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: NOW
        }
      ]
    },
    unifiedTabs: {
      [OWN]: [
        {
          id: 'own-tab',
          entityId: 'own-tab',
          groupId: 'group-1',
          worktreeId: OWN,
          contentType: 'terminal',
          label: 'Terminal 1',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: NOW
        }
      ]
    },
    terminalLayoutsByTabId: {
      'own-tab': {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'leaf-1': 'own-pty' }
      }
    },
    lastVisitedAtByWorktreeId: { [OWN]: NOW },
    activeTabIdByWorktree: { [OWN]: 'own-tab' }
  }
}

describe('window-session-write cache invalidation', () => {
  it('strips teammate entries added via patch-entries after warming clean stored caches', () => {
    const stored = baseSession()
    const warmEntries: WorkspaceSessionEntriesPatch = {
      fields: { activeTabId: 'own-tab' },
      entries: { lastVisitedAtByWorktreeId: { set: { [OWN]: NOW + 1 }, remove: [] } }
    }
    const warmPatch = applyWorkspaceSessionEntriesPatch(stored, warmEntries)
    expect(windowSessionWrite(LOCAL_EXECUTION_HOST_ID, warmPatch, stored, warmEntries)).toBe(
      warmPatch
    )

    const teammateEntries: WorkspaceSessionEntriesPatch = {
      fields: { activeTabId: 'view-tab' },
      entries: {
        lastVisitedAtByWorktreeId: { set: { [VIEW]: NOW + 2 }, remove: [] },
        tabsByWorktree: {
          set: {
            [VIEW]: [
              {
                id: 'view-tab',
                ptyId: null,
                worktreeId: VIEW,
                title: 'Mate',
                customTitle: null,
                color: null,
                sortOrder: 0,
                createdAt: NOW
              }
            ]
          },
          remove: []
        },
        clientHostedBrowserCloseIntentsByEnvironment: {
          set: {
            [VIEW_OWNER]: [{ browserPageId: 'page-1', worktreeId: VIEW, closedAt: NOW }]
          },
          remove: []
        }
      }
    }
    const patch = applyWorkspaceSessionEntriesPatch(stored, teammateEntries)
    const written = windowSessionWrite(LOCAL_EXECUTION_HOST_ID, patch, stored, teammateEntries)

    expect(written?.lastVisitedAtByWorktreeId).toEqual({ [OWN]: NOW })
    expect(written?.tabsByWorktree).toEqual(stored.tabsByWorktree)
    expect(written?.clientHostedBrowserCloseIntentsByEnvironment).toEqual({})
    expect(written?.activeTabId).toBe('own-tab')
  })

  it('strips a leaked teammate-view PTY introduced through patch-entries after warm clean state', () => {
    const stored = baseSession()
    const warmEntries: WorkspaceSessionEntriesPatch = {
      fields: { activeTabId: 'own-tab' },
      entries: {}
    }
    windowSessionWrite(
      LOCAL_EXECUTION_HOST_ID,
      applyWorkspaceSessionEntriesPatch(stored, warmEntries),
      stored,
      warmEntries
    )

    const leakedPty = toRemoteRuntimePtyId('mate-pty', VIEW_OWNER)
    const leakedEntries: WorkspaceSessionEntriesPatch = {
      fields: { activeTabId: 'leaked-tab' },
      entries: {
        tabsByWorktree: {
          set: {
            [OWN]: [
              ...stored.tabsByWorktree[OWN]!,
              {
                id: 'leaked-tab',
                ptyId: leakedPty,
                worktreeId: OWN,
                title: 'Leaked',
                customTitle: null,
                color: null,
                sortOrder: 1,
                createdAt: NOW
              }
            ]
          },
          remove: []
        }
      }
    }
    const patch = applyWorkspaceSessionEntriesPatch(stored, leakedEntries)
    const written = windowSessionWrite(LOCAL_EXECUTION_HOST_ID, patch, stored, leakedEntries)

    expect(written?.tabsByWorktree?.[OWN]?.map((tab) => tab.id)).toEqual(['own-tab'])
    expect(written?.activeTabId).toBe('own-tab')
  })

  it('invalidates cleanly when stored adds and then removes a teammate row', () => {
    const cleanStored = baseSession()
    const cleanPatch = { activeTabId: 'own-tab' }
    expect(withoutTeammateWorkspaces(cleanPatch, cleanStored)).toBe(cleanPatch)

    const dirtyStored: WorkspaceSessionState = {
      ...cleanStored,
      unifiedTabs: {
        ...cleanStored.unifiedTabs,
        [OWN]: [
          ...cleanStored.unifiedTabs![OWN]!,
          {
            id: 'view-unified',
            entityId: 'view-unified',
            groupId: 'group-1',
            worktreeId: VIEW,
            contentType: 'terminal',
            label: 'Mate',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: NOW
          }
        ]
      }
    }
    const focusOnViewTab = { activeTabId: 'view-unified' }
    expect(withoutTeammateWorkspaces(focusOnViewTab, dirtyStored).activeTabId).toBe('own-tab')

    // Replacing stored with a clean snapshot again must restore clean pass-through.
    const removedStored: WorkspaceSessionState = {
      ...dirtyStored,
      unifiedTabs: { [OWN]: cleanStored.unifiedTabs![OWN]! }
    }
    const patchWithNewTab = { activeTabId: 'view-unified' }
    expect(withoutTeammateWorkspaces(patchWithNewTab, removedStored)).toBe(patchWithNewTab)
  })

  it('still strips teammate keys when entries removes a stored teammate key or omits entries map', () => {
    const dirtyStored: WorkspaceSessionState = {
      ...baseSession(),
      lastVisitedAtByWorktreeId: { [OWN]: NOW, [VIEW]: NOW + 1 }
    }
    // Removing the teammate key leaves only OWN and must return clean.
    const removeEntries: WorkspaceSessionEntriesPatch = {
      fields: {},
      entries: { lastVisitedAtByWorktreeId: { set: {}, remove: [VIEW] } }
    }
    const afterRemove = applyWorkspaceSessionEntriesPatch(dirtyStored, removeEntries)
    const writtenAfterRemove = windowSessionWrite(
      LOCAL_EXECUTION_HOST_ID,
      afterRemove,
      dirtyStored,
      removeEntries
    )
    expect(writtenAfterRemove).toBe(afterRemove)
    expect(writtenAfterRemove?.lastVisitedAtByWorktreeId).toEqual({ [OWN]: NOW })

    // Whole-field override in `fields` (not in `entries`) must still be scanned and stripped.
    const wholeFieldEntries: WorkspaceSessionEntriesPatch = {
      fields: { lastVisitedAtByWorktreeId: { [OWN]: NOW, [VIEW]: NOW + 2 } },
      entries: {}
    }
    const wholePatch = applyWorkspaceSessionEntriesPatch(baseSession(), wholeFieldEntries)
    const writtenWhole = windowSessionWrite(
      LOCAL_EXECUTION_HOST_ID,
      wholePatch,
      baseSession(),
      wholeFieldEntries
    )
    expect(writtenWhole?.lastVisitedAtByWorktreeId).toEqual({ [OWN]: NOW })
  })
})
