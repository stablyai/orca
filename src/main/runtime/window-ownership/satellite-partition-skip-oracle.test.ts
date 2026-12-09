import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import type { PersistedOwnershipWindowRecord } from '../../../shared/window-ownership/window-claim-restore'
import {
  WINDOW_OWNERSHIP_PAYLOAD_VERSION,
  projectIdentityOf,
  type WindowClaim
} from '../../../shared/window-ownership/window-claims'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import type { WorkspaceSessionEntriesPatch } from '../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { WindowOwnershipService } from './window-ownership'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'
import { createWindowSessionFencer } from './window-view-session-fencer'

const RT1 = toRuntimeExecutionHostId('paired-host-1')
const RT2 = toRuntimeExecutionHostId('paired-host-2')
const SSH1: ExecutionHostId = 'ssh:remote-box'
const ALL_NON_LOCAL_HOSTS: readonly ExecutionHostId[] = [RT1, RT2, SSH1]

function makeStoredSession(worktreeId: string, tabId: string): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: tabId,
          ptyId: null,
          worktreeId,
          title: 'Initial',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      [tabId]: { root: null, activeLeafId: null, expandedLeafId: null }
    },
    activeTabIdByWorktree: { [worktreeId]: tabId }
  }
}

function makeForeignEntriesPatch(worktreeId: string, tabId: string): WorkspaceSessionEntriesPatch {
  return {
    fields: {},
    entries: {
      tabsByWorktree: {
        set: {
          [worktreeId]: [
            {
              id: tabId,
              ptyId: null,
              worktreeId,
              title: 'Updated From Satellite',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ]
        },
        remove: []
      },
      activeTabIdByWorktree: {
        set: { [worktreeId]: tabId },
        remove: []
      },
      lastVisitedAtByWorktreeId: {
        set: { [worktreeId]: 999_999 },
        remove: []
      }
    }
  }
}

function makeForeignWholePatch(worktreeId: string, tabId: string): WorkspaceSessionPatch {
  return {
    tabsByWorktree: {
      [worktreeId]: [
        {
          id: tabId,
          ptyId: null,
          worktreeId,
          title: 'Whole Patch From Satellite',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    activeTabIdByWorktree: { [worktreeId]: tabId }
  }
}

type FixtureWindowListRecord = PersistedOwnershipWindowRecord & {
  readonly payload: {
    readonly v: typeof WINDOW_OWNERSHIP_PAYLOAD_VERSION
    readonly claims: readonly WindowClaim[]
    readonly view: { readonly activeWorkspace: null; readonly activeRepoId: null }
  }
}

/** Derive which non-local hosts a window owns directly from raw window-list records (independent of renderer predicates). */
function hostsClaimedInWindowList(
  records: readonly FixtureWindowListRecord[],
  windowKey: string
): Set<ExecutionHostId> {
  const hosts = new Set<ExecutionHostId>()
  const record = records.find((entry) => entry.windowKey === windowKey)
  for (const claim of record?.payload.claims ?? []) {
    hosts.add(claim.hostId)
  }
  return hosts
}

describe('S3 independent fencer oracle for secondary-window partition skips', () => {
  it('every non-local partition skipped by a satellite window is rejected by main fencer across entries, whole-patch, and state writes', async () => {
    const localWs = 'repo-local::/wt-local'
    const rt1Ws = 'repo-rt1::/wt-rt1'
    const rt2Ws = 'repo-rt2::/wt-rt2'
    const ssh1Ws = 'repo-ssh1::/wt-ssh1'

    const windowListRecords: FixtureWindowListRecord[] = [
      {
        windowKey: 'win-local-only',
        kind: 'workspace',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [{ kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: localWs }],
          view: { activeWorkspace: null, activeRepoId: null }
        }
      },
      {
        windowKey: 'win-rt1-project',
        kind: 'project',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [{ kind: 'project', hostId: RT1, repoId: 'repo-rt1' }],
          view: { activeWorkspace: null, activeRepoId: null }
        }
      },
      {
        windowKey: 'win-empty-satellite',
        kind: 'workspace',
        payload: {
          v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
          claims: [],
          view: { activeWorkspace: null, activeRepoId: null }
        }
      }
    ]

    const noopPorts = createNoopWindowOwnershipPorts()
    const ownership = new WindowOwnershipService({
      catalog: {
        ...noopPorts.catalog,
        getRestoreCatalogSnapshot: () => ({
          registeredProjects: new Set([
            projectIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-local'),
            projectIdentityOf(RT1, 'repo-rt1'),
            projectIdentityOf(RT2, 'repo-rt2'),
            projectIdentityOf(SSH1, 'repo-ssh1')
          ]),
          existingFolderWorkspaces: new Set()
        }),
        getMembershipInput: () => ({
          rows: [
            wt(localWs, 'repo-local', { hostId: LOCAL_EXECUTION_HOST_ID }),
            wt(rt1Ws, 'repo-rt1', { hostId: RT1 }),
            wt(rt2Ws, 'repo-rt2', { hostId: RT2 }),
            wt(ssh1Ws, 'repo-ssh1', { hostId: SSH1 })
          ]
        })
      }
    })
    await ownership.beginRestore(Promise.resolve(windowListRecords))
    const fencer = createWindowSessionFencer({
      ownerOf: ownership.ownerOf,
      shareOf: ownership.shareOf,
      hasSecondaryClaims: ownership.hasSecondaryClaims,
      updateWindowView: (key, update) => ownership.updateWindowView(key, update)
    })

    const fixturesByHost: Record<ExecutionHostId, { worktreeId: string; tabId: string }> = {
      [LOCAL_EXECUTION_HOST_ID]: { worktreeId: localWs, tabId: 'tab-local' },
      [RT1]: { worktreeId: rt1Ws, tabId: 'tab-rt1' },
      [RT2]: { worktreeId: rt2Ws, tabId: 'tab-rt2' },
      [SSH1]: { worktreeId: ssh1Ws, tabId: 'tab-ssh1' }
    }

    for (const windowKey of ['win-local-only', 'win-rt1-project', 'win-empty-satellite']) {
      const ownedHosts = hostsClaimedInWindowList(windowListRecords, windowKey)
      for (const hostId of ALL_NON_LOCAL_HOSTS) {
        const { worktreeId, tabId } = fixturesByHost[hostId]!
        const stored = makeStoredSession(worktreeId, tabId)
        const entriesPatch = makeForeignEntriesPatch(worktreeId, tabId)
        const wholePatch = makeForeignWholePatch(worktreeId, tabId)
        const stateUpdate: WorkspaceSessionState = {
          ...stored,
          ...wholePatch
        }

        let entriesRejected = false
        const fencedEntries = fencer.fenceEntriesPatch(
          stored,
          entriesPatch,
          hostId,
          windowKey,
          () => {
            entriesRejected = true
          }
        )
        let patchRejected = false
        const fencedPatch = fencer.fencePatch(stored, wholePatch, hostId, windowKey, () => {
          patchRejected = true
        })
        let stateRejected = false
        const fencedState = fencer.fenceState(stored, stateUpdate, hostId, windowKey, () => {
          stateRejected = true
        })

        if (!ownedHosts.has(hostId)) {
          // Every non-local host skipped by this satellite MUST be rejected as foreign with zero accepted mutations.
          expect(entriesRejected, `${windowKey} -> ${hostId} entries rejected`).toBe(true)
          expect(fencedEntries.entries, `${windowKey} -> ${hostId} entries empty`).toEqual({})
          expect(fencedEntries.fields, `${windowKey} -> ${hostId} fields empty`).toEqual({})
          expect(patchRejected, `${windowKey} -> ${hostId} patch rejected`).toBe(true)
          expect(fencedPatch, `${windowKey} -> ${hostId} patch empty`).toEqual({})
          expect(stateRejected, `${windowKey} -> ${hostId} state rejected`).toBe(true)
          expect(fencedState.tabsByWorktree, `${windowKey} -> ${hostId} state unchanged`).toEqual(
            stored.tabsByWorktree
          )
        } else {
          // Every non-local host owned by this satellite MUST pass through the fencer without foreign rejection.
          expect(entriesRejected, `${windowKey} -> ${hostId} owned entries accepted`).toBe(false)
          expect(fencedEntries.entries.tabsByWorktree?.set).toHaveProperty(worktreeId)
          expect(patchRejected, `${windowKey} -> ${hostId} owned patch accepted`).toBe(false)
          expect(fencedPatch.tabsByWorktree).toHaveProperty(worktreeId)
          expect(stateRejected, `${windowKey} -> ${hostId} owned state accepted`).toBe(false)
          expect(fencedState.tabsByWorktree[worktreeId]?.[0]?.title).toBe(
            'Whole Patch From Satellite'
          )
        }
      }
    }
  })
})
