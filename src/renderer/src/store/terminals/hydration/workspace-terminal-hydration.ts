import { markFullResync } from '@/store/record-transitions/keyed-record-transitions'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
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
import type { TerminalSlice, TerminalStoreGet, TerminalStoreSet } from '../terminal-state'
import { buildRuntimeSessionPlaceholders } from './workspace-terminal-placeholders'
import { repoCatalogSource } from '../../repos/saved-host-catalog-rows'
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
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  currentWindowWorkspaceRef,
  isTabWindow,
  isWorkspaceOwnedByThisWindow,
  isWorkspaceWindow,
  workspaceRefForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { retainPairedTerminalTabCloseIntentsForCatalog } from '../../../runtime/web-session-tabs-sync/closing/paired-terminal-tab-close-intents'
import { knownRuntimeHostIds } from '../../../runtime/hosts/known-runtime-host-ids'
import { agentHomeHostId } from '../../../runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

export function createWorkspaceTerminalHydrationActions(
  set: TerminalStoreSet,
  get: TerminalStoreGet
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
          isRepoCatalogKnown: (hostId) => repoCatalogSource(get, hostId) !== null
        })
        const validWorktreeIds = buildValidWorktreeIdsForSessionHydration(
          {
            repos: runtimeSessionPlaceholders.repos,
            worktreesByRepo: runtimeSessionPlaceholders.worktreesByRepo,
            detectedWorktreesByRepo: s.detectedWorktreesByRepo
          },
          collectPersistedWorktreeIdsForSessionHydration(session)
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
        } = buildWorkspaceTerminalRowPlan(session, validWorktreeIds)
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
        const claimed = currentWindowWorkspaceRef()
        const normalizedSessionActiveWorktreeId =
          session.activeWorktreeId && isPersonWorkspaceKey(session.activeWorktreeId)
            ? homeOfPersonWorkspace(session.activeWorktreeId)
            : session.activeWorktreeId
        // A shared agent's Home restores on its live share's host, healing a save from an ended share.
        const resolveSessionExecutionHostId = (worktreeId: string | null): ExecutionHostId | null =>
          worktreeId
            ? (agentHomeHostId(worktreeId, {
                current: session.activeWorkspaceExecutionHostId,
                rows: selectFolderWorkspaces(s)
              }) ??
              session.activeWorkspaceExecutionHostId ??
              null)
            : null
        const resolvedActiveWorkspace = ((): {
          readonly worktreeId: string | null
          readonly executionHostId: ExecutionHostId | null
        } => {
          if (isTabWindow()) {
            // Keep tab windows tied to their group claim; never inherit main's active workspace.
            return claimed && validWorktreeIds.has(claimed.workspaceKey)
              ? { worktreeId: claimed.workspaceKey, executionHostId: claimed.hostId }
              : { worktreeId: null, executionHostId: null }
          }
          if (isWorkspaceWindow()) {
            const sessionHostId = resolveSessionExecutionHostId(normalizedSessionActiveWorktreeId)
            if (
              normalizedSessionActiveWorktreeId &&
              validWorktreeIds.has(normalizedSessionActiveWorktreeId) &&
              isWorkspaceOwnedByThisWindow(normalizedSessionActiveWorktreeId, sessionHostId)
            ) {
              return {
                worktreeId: normalizedSessionActiveWorktreeId,
                executionHostId: workspaceRefForRenderer(
                  normalizedSessionActiveWorktreeId,
                  sessionHostId
                ).hostId
              }
            }
            // Fall back to the primary claim only when main projected no valid owned active workspace.
            return claimed && validWorktreeIds.has(claimed.workspaceKey)
              ? { worktreeId: claimed.workspaceKey, executionHostId: claimed.hostId }
              : { worktreeId: null, executionHostId: null }
          }
          if (
            normalizedSessionActiveWorktreeId &&
            validWorktreeIds.has(normalizedSessionActiveWorktreeId)
          ) {
            return {
              worktreeId: normalizedSessionActiveWorktreeId,
              executionHostId: resolveSessionExecutionHostId(normalizedSessionActiveWorktreeId)
            }
          }
          // An empty workspace is valid; fall back from active repo to avoid a blank landing screen.
          return {
            worktreeId: fallbackActiveWorktreeId,
            executionHostId: resolveSessionExecutionHostId(fallbackActiveWorktreeId)
          }
        })()
        const activeWorktreeId = resolvedActiveWorkspace.worktreeId
        // Derive from the restored worktree; older builds could persist a key naming another workspace.
        const activeWorkspaceKey: WorkspaceKey | null = activeWorktreeId
          ? isWorkspaceKey(activeWorktreeId)
            ? activeWorktreeId
            : worktreeWorkspaceKey(activeWorktreeId)
          : null
        const activeWorkspaceExecutionHostId = activeWorkspaceKey
          ? resolvedActiveWorkspace.executionHostId
          : null
        // Follow the canonical row that inherited the PTY or restart loses focus on a still-mounted session.
        const restoredActiveTabId = session.activeTabId
          ? (canonicalTabIdBySubsumedTabId.get(session.activeTabId) ?? session.activeTabId)
          : null
        const normalizedFallbackTabId =
          normalizedSessionActiveWorktreeId !== session.activeWorktreeId && activeWorktreeId
            ? (session.activeTabIdByWorktree?.[activeWorktreeId] ?? null)
            : null
        const activeTabId =
          normalizedSessionActiveWorktreeId !== session.activeWorktreeId
            ? normalizedFallbackTabId && validTabIds.has(normalizedFallbackTabId)
              ? normalizedFallbackTabId
              : null
            : restoredActiveTabId && validTabIds.has(restoredActiveTabId)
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
          worktreeNavHistory: activeWorktreeId ? [activeWorktreeId] : [],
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
