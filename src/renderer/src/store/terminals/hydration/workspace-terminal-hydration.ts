import { projectSnapshot } from '@/store/chunked-snapshot'
import { workspaceHistoryEntry } from '@/store/slices/ui/workspace-navigation-workspace-entry'
import { markFullResync } from '@/store/record-transitions/keyed-record-transitions'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  type WorkspaceKey,
  folderWorkspaceKey,
  isWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey
} from '../../../../../shared/workspace/identity/person-workspace-key'
import { buildByIdIndex } from '../../../../../shared/collections/first-row-by-id-index'
import { addAdditionalValidWorkspaceKeys } from '@/lib/workspace/persistence/workspace-session-hydration-keys'
import {
  buildValidWorktreeIdsForSessionHydration,
  collectPersistedWorktreeIdsForSessionHydration
} from '../../../../../shared/worktree/catalog/degraded-repo-worktree-validity'
import type { TerminalSlice } from '../terminal-state'
import {
  buildRuntimeSessionPlaceholders,
  withPlaceholderProjectGroups
} from './workspace-terminal-placeholders'
import {
  getSavedHostCatalogProjectGroups,
  getSavedHostCatalogRepo,
  hasLiveProjectGroupCatalogApplied,
  isRepoUnlistedByHost
} from '../../repos/saved-host-catalog-rows'
import { dropReplacedDistroBindingsOfLiveHosts } from '../../repos/live-catalog-stale-bindings'
import {
  markFullWorkspaceHydration,
  targetScopedWorkspaceHydrationPatch,
  transferNormalizedTerminalLayoutPtyOwnership,
  type TerminalLayoutPtyOwnershipTransfer,
  type WorkspaceHydrationPatch
} from './workspace-terminal-hydration-patch'
import { buildWorkspaceTerminalRowPlan } from './workspace-terminal-row-plan'
import { pickFallbackActiveWorktree } from './workspace-terminal-fallback-worktree'
import { buildWorkspaceTerminalReconnectPlan } from './workspace-terminal-reconnect-plan'
import { buildWorkspaceTerminalLayoutPlan } from './workspace-terminal-layout-plan'
import { addHydratedSshWorktreePlaceholders } from './workspace-terminal-ssh-placeholders'
import { retainUnverifiedPtyLossTabIds } from '../pty/terminal-unverified-pty-loss'
import { restoreActiveTabIdByWorktree } from './workspace-terminal-active-tabs'
import { resolveHydratedActiveWorkspace } from './workspace-terminal-host-validity'
import { retainPairedTerminalTabCloseIntentsForCatalog } from '../../../runtime/web-session-tabs-sync/closing/paired-terminal-tab-close-intents'
import { knownRuntimeHostIds } from '../../../runtime/hosts/known-runtime-host-ids'
import type { AppStoreGet, AppStoreSet } from '../../types'

export function createWorkspaceTerminalHydrationActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<TerminalSlice, 'hydrateWorkspaceSession'> {
  return {
    hydrateWorkspaceSession: (session, options) => {
      const ownershipTransferTabIds = options?.replaceWorkspaceKeys
        ? new Set(
            options.replaceWorkspaceKeys.flatMap((workspaceKey) =>
              (session.tabsByWorktree[workspaceKey] ?? []).map((tab) => tab.id)
            )
          )
        : null
      const ownershipTransfersByTabId = new Map<string, TerminalLayoutPtyOwnershipTransfer[]>()
      set((s) => {
        const priorWorktreesByRepo = s.worktreesByRepo
        const runtimeSessionPlaceholders = buildRuntimeSessionPlaceholders({
          repos: s.repos,
          runtimeHostIdByWorkspaceSessionKey: options?.runtimeHostIdByWorkspaceSessionKey ?? {},
          worktreesByRepo: priorWorktreesByRepo,
          isRepoUnlisted: (hostId, repoId) => isRepoUnlistedByHost(get, hostId, repoId),
          getSavedRepo: (hostId, repoId) => getSavedHostCatalogRepo(get, hostId, repoId)
        })
        const hydratedProjectGroups = withPlaceholderProjectGroups(
          s.projectGroups,
          runtimeSessionPlaceholders.repos,
          (hostId) => getSavedHostCatalogProjectGroups(get, hostId),
          (hostId) => hasLiveProjectGroupCatalogApplied(get, hostId)
        )
        const detectedWorktreesByRepo = selectDetectedWorktreesByRepo(s)
        const persistedWorktreeIds = collectPersistedWorktreeIdsForSessionHydration(session)
        const validWorktreeIds = buildValidWorktreeIdsForSessionHydration(
          {
            repos: runtimeSessionPlaceholders.repos,
            worktreesByRepo: runtimeSessionPlaceholders.worktreesByRepo,
            detectedWorktreesByRepo
          },
          persistedWorktreeIds
        )
        const knownRepoIds = new Set(runtimeSessionPlaceholders.repos.map((r) => r.id))
        // Floating Workspace uses session hydration despite being repo-less so daemon PTYs survive restart.
        validWorktreeIds.add(FLOATING_TERMINAL_WORKTREE_ID)
        for (const workspace of s.folderWorkspaces) {
          validWorktreeIds.add(folderWorkspaceKey(workspace.id))
        }
        addAdditionalValidWorkspaceKeys(validWorktreeIds, options)
        const {
          canonicalTabIdBySubsumedTabId,
          reconnectPtyIdByRetainedTabId,
          releasedPtyIdsByTabId,
          sleepingAgentSessionsByPaneKey,
          tabsByWorktree,
          validTabIds
        } = buildWorkspaceTerminalRowPlan(session, validWorktreeIds, {
          serverSavedKeys: options?.serverSavedTerminalKeys
        })
        const fallbackActiveWorktreeId =
          !session.activeWorktreeId &&
          session.activeRepoId &&
          knownRepoIds.has(session.activeRepoId)
            ? (pickFallbackActiveWorktree({
                candidates: runtimeSessionPlaceholders.worktreesByRepo[session.activeRepoId] ?? [],
                session,
                tabsByWorktree
              })?.id ?? null)
            : null
        const normalizedSessionActiveWorktreeId =
          session.activeWorktreeId && isPersonWorkspaceKey(session.activeWorktreeId)
            ? homeOfPersonWorkspace(session.activeWorktreeId)
            : session.activeWorktreeId
        const { activeWorktreeId, executionHostId } = resolveHydratedActiveWorkspace({
          normalizedSessionActiveWorktreeId,
          sessionExecutionHostId: session.activeWorkspaceExecutionHostId,
          fallbackActiveWorktreeId,
          hostValidity: {
            repos: runtimeSessionPlaceholders.repos,
            catalogWorktreesByRepo: priorWorktreesByRepo,
            hydratedWorktreesByRepo: runtimeSessionPlaceholders.worktreesByRepo,
            hydratedDetectedWorktreesByRepo: detectedWorktreesByRepo,
            worktreeCatalogAuthorityByRepoHost: s.worktreeCatalogAuthorityByRepoHost,
            hydratedFolderWorkspaces: selectFolderWorkspaces(s),
            validWorktreeIds,
            persistedWorktreeIds,
            runtimeHostIdByWorkspaceSessionKey: options?.runtimeHostIdByWorkspaceSessionKey
          }
        })
        // Derive from the restored worktree; older builds could persist a key naming another workspace.
        const activeWorkspaceKey: WorkspaceKey | null = activeWorktreeId
          ? isWorkspaceKey(activeWorktreeId)
            ? activeWorktreeId
            : worktreeWorkspaceKey(activeWorktreeId)
          : null
        const activeWorkspaceExecutionHostId = activeWorkspaceKey ? executionHostId : null
        // Follow the canonical row that inherited the PTY or restart loses focus on a still-mounted session.
        const restoredActiveTabId = session.activeTabId
          ? (canonicalTabIdBySubsumedTabId.get(session.activeTabId) ?? session.activeTabId)
          : null
        // Why: session.activeTabId names the session workspace's tab; a normalized, fallback or window-claimed workspace restores its own remembered tab below.
        let activeTabId =
          activeWorktreeId !== null &&
          restoredActiveTabId !== null &&
          validTabIds.has(restoredActiveTabId) &&
          (activeWorktreeId === session.activeWorktreeId ||
            (!session.activeTabIdByWorktree &&
              (tabsByWorktree[activeWorktreeId]?.some((tab) => tab.id === restoredActiveTabId) ??
                false)))
            ? restoredActiveTabId
            : null
        const activeRepoId =
          session.activeRepoId &&
          runtimeSessionPlaceholders.repos.some((repo) => repo.id === session.activeRepoId)
            ? session.activeRepoId
            : null
        const {
          pendingReconnectPtyIdByTabId,
          pendingReconnectTabByWorktree,
          pendingReconnectWorktreeIds
        } = buildWorkspaceTerminalReconnectPlan({
          reconnectPtyIdByRetainedTabId,
          releasedPtyIdsByTabId,
          repos: runtimeSessionPlaceholders.repos,
          session,
          validTabIds,
          validWorktreeIds,
          worktreesByRepo: runtimeSessionPlaceholders.worktreesByRepo
        })
        const activeTabIdByWorktree = restoreActiveTabIdByWorktree({
          session,
          validWorktreeIds,
          validTabIds,
          canonicalTabIdBySubsumedTabId,
          tabsByWorktree,
          activeWorktreeId,
          activeTabId
        })
        if (activeWorktreeId !== session.activeWorktreeId) {
          activeTabId = activeWorktreeId ? (activeTabIdByWorktree[activeWorktreeId] ?? null) : null
        }
        const worktreesByRepo = addHydratedSshWorktreePlaceholders(
          runtimeSessionPlaceholders.repos,
          runtimeSessionPlaceholders.worktreesByRepo,
          tabsByWorktree
        )
        // Why: record restored active worktrees to avoid suppressing later real activity.
        const nextEverActivated = new Set(s.everActivatedWorktreeIds)
        if (activeWorktreeId) {
          nextEverActivated.add(activeWorktreeId)
        }
        // Index once: flattening tabs per persisted layout costs O(tabs × layouts).
        const allTabs = Object.values(tabsByWorktree).flat()
        const tabById = buildByIdIndex(allTabs)
        const hydrated: WorkspaceHydrationPatch = {
          activeRepoId,
          activeWorktreeId,
          activeWorkspaceKey,
          activeWorkspaceExecutionHostId,
          activeTabId,
          activeTabIdByWorktree,
          restoredRuntimeHostIdByWorkspaceSessionKey:
            options?.runtimeHostIdByWorkspaceSessionKey ?? {},
          // Mid-session SSH pulls omit the shadow; clearing it would lose co-claimant rows needed by the next write.
          ...(options?.contestedHostWorkspaceSessions
            ? { contestedHostWorkspaceSessions: options.contestedHostWorkspaceSessions }
            : {}),
          ...(options?.contestedPrimaryHostBySessionKey
            ? { contestedPrimaryHostBySessionKey: options.contestedPrimaryHostBySessionKey }
            : {}),
          ...(options?.hydratedRuntimeSessionHostIds
            ? { hydratedRuntimeSessionHostIds: options.hydratedRuntimeSessionHostIds }
            : {}),
          repos: runtimeSessionPlaceholders.repos,
          ...(hydratedProjectGroups === s.projectGroups
            ? {}
            : { projectGroups: hydratedProjectGroups }),
          tabsByWorktree,
          worktreesByRepo,
          // Placeholder rows need a rank; the sidebar sort only recomputes on an epoch bump.
          ...(worktreesByRepo === priorWorktreesByRepo ? {} : { sortEpoch: s.sortEpoch + 1 }),
          // Prune focus recency only after hydration in App.tsx; SSH listings may still be arriving.
          lastVisitedAtByWorktreeId: session.lastVisitedAtByWorktreeId ?? {},
          // Missing write-once markers mean an older writer, not that defaults were never applied (#18117).
          defaultTerminalTabsAppliedByWorktreeId: {
            ...session.defaultTerminalTabsAppliedByWorktreeId,
            ...s.defaultTerminalTabsAppliedByWorktreeId
          },
          // Only main’s session carries close records; SSH pull hydration must preserve the mirror when absent.
          closedTerminalTabTombstonesByTabId:
            session.closedTerminalTabTombstonesByTabId ?? s.closedTerminalTabTombstonesByTabId,
          // Pull merges omit intents; only startup replaces them wholesale before snapshots can hide tabs. Filter against the known hosts once loaded to discard servers removed while closed.
          pairedTerminalTabCloseIntentsByEnvironment: retainPairedTerminalTabCloseIntentsForCatalog(
            session.pairedTerminalTabCloseIntentsByEnvironment ??
              s.pairedTerminalTabCloseIntentsByEnvironment,
            knownRuntimeHostIds(
              s.runtimeEnvironmentCatalogHydrated
                ? s.runtimeEnvironments.map((environment) => environment.id)
                : null
            )
          ),
          automaticAgentResumeClaimsByTabId: {},
          sleepingAgentSessionsByPaneKey,
          pendingReconnectWorktreeIds,
          pendingReconnectTabByWorktree,
          pendingReconnectPtyIdByTabId,
          everActivatedWorktreeIds: nextEverActivated,
          unverifiedPtyLossTabIds: retainUnverifiedPtyLossTabIds(
            s.unverifiedPtyLossTabIds,
            validTabIds
          ),
          // Why: seed hydrated active worktrees so the first activation has a Back target.
          worktreeNavHistory: activeWorktreeId
            ? [
                workspaceHistoryEntry(
                  projectSnapshot(s, {
                    repos: runtimeSessionPlaceholders.repos,
                    projectGroups: hydratedProjectGroups,
                    worktreesByRepo
                  }),
                  activeWorktreeId,
                  activeWorkspaceExecutionHostId
                )
              ]
            : [],
          worktreeNavHistoryIndex: activeWorktreeId ? 0 : -1,
          ptyIdsByTabId: markFullResync(
            Object.fromEntries(allTabs.map((tab) => [tab.id, []] as const)),
            'hydration'
          ),
          terminalLayoutsByTabId: buildWorkspaceTerminalLayoutPlan({
            ownershipTransfersByTabId,
            ownershipTransferTabIds,
            releasedPtyIdsByTabId,
            session,
            tabById,
            validTabIds
          }),
          localOnlyScrollbackByTabId: Object.fromEntries(
            Object.entries(session.localOnlyScrollbackByTabId ?? {}).filter(([tabId]) =>
              validTabIds.has(tabId)
            )
          )
        }
        return options?.replaceWorkspaceKeys
          ? targetScopedWorkspaceHydrationPatch(s, hydrated, session, options)
          : markFullWorkspaceHydration(hydrated)
      })
      for (const [tabId, transfers] of ownershipTransfersByTabId) {
        transferNormalizedTerminalLayoutPtyOwnership(get(), tabId, transfers)
      }
      dropReplacedDistroBindingsOfLiveHosts(set, get, options?.runtimeHostIdByWorkspaceSessionKey)
    }
  }
}
