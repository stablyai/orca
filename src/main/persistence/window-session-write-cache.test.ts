import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import { personWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'
import { teammateViewOwner } from '../../shared/workspace/identity/teammate-view-owner-name'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  applyWorkspaceSessionEntriesPatch,
  type WorkspaceSessionEntriesPatch
} from '../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { windowSessionWrite } from './window-session-write'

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
})
