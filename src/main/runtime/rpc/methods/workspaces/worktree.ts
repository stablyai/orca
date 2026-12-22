import { readCallerStoreInstallationId } from '../../../hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../../../persistence/loading-store/user-data-path'
import {
  finishAutomationWorkspaceProvenanceRequest,
  releaseAutomationWorkspaceProvenanceRequest,
  resolveAutomationWorkspaceProvenance,
  resolveClientAutomationWorkspaceProvenance
} from '../../../../automations/ownership/workspace-provenance'
import { getLocalWorktreeCatalogVersion } from '../../../../workspaces/catalog/local-worktree-scan-generation'
import { getExplicitWorktreeIdSelector } from '../../../workspaces/catalog/runtime-worktree-selection'
import { splitWorktreeId } from '../../../../../shared/worktree/id'
import { buildCliWorkspaceProvenance } from '../../../../../shared/worktree/creation/cli-workspace-provenance'
import { createWorktreeWithStartupAgent } from '../../../../agent-launch/startup-agent-worktree-create'
import { notShared, defineMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { buildManagedWorktreeCreateArgs, worktreeCreateRepoSelector } from './worktree-create-args'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'
import { resolveRuntimeNavigationTarget } from '../../../../../shared/remote-runtime/session-graph/runtime-navigation'
import { resolveRpcWorkspaceCreatorProvenance } from '../../callers/workspace-creator-context'
import {
  WorktreeCreate,
  WorktreePrefetchCreateBase
} from '../../../../../shared/rpc-contract/workspaces/worktree-create-params'
import {
  WorktreeActivate,
  WorktreeForceDeleteBranch,
  WorktreeRemoveRequest,
  WorktreePreviewNestedRemoval,
  WorktreeResolveMrBase,
  WorktreeResolvePrBase,
  WorktreeRunApprovedSetup,
  WorktreeSortOrder,
  WorktreeTeardownMissingTerminalsParams,
  WorktreeResolveCallerParent
} from '../../../../../shared/rpc-contract/workspaces/worktree-params'
import { WORKTREE_CATALOG_METHODS } from './worktree-catalog-methods'
import { WORKTREE_PROVISIONED_ROOT_METHOD } from './worktree-provisioned-root-method'
import { waitsForWorktreeRemoval } from '../../workspace-client-views/worktree-removal-marker-projection'
import { queueWorkspaceDelete } from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import {
  assertCanAnswerCallerFirst,
  removeAnsweringCallerFirst,
  type BeforeCallerStop
} from '../../../workspaces/removal/reply-before-caller-stop'
import { WORKTREE_SLEEP_METHOD } from './worktree-sleep-method'
import { WORKTREE_SHOW_METHOD } from './worktree-show-method'
import { WORKTREE_SET_METHOD } from './worktree-set-method'
import { runApprovedCreatedWorktreeSetup } from '../../../workspaces/creation/created-worktree-approved-setup'
import { worktreeCreateDedupeOptions } from '../../../workspaces/creation/worktree-create-idempotency'

export const WORKTREE_METHODS = [
  ...WORKTREE_CATALOG_METHODS,
  defineMethod({
    name: 'worktree.teardownMissingTerminals',
    ...notShared('workspace'),
    params: WorktreeTeardownMissingTerminalsParams,
    handler: async (params, { runtime }) =>
      runtime.teardownMissingManagedWorktreeTerminals(
        params.repo,
        params.worktreeIds,
        params.connectionId
      )
  }),
  defineMethod({
    name: 'worktree.runApprovedSetup',
    ...notShared('workspace'),
    params: WorktreeRunApprovedSetup,
    handler: async (params, { runtime }) =>
      runApprovedCreatedWorktreeSetup(runtime, params.worktree, params.approvedSetupHash, {
        wslUserAct: true
      })
  }),
  defineMethod({
    name: 'worktree.lineageList',
    ...notShared('workspace'),
    params: null,
    handler: async (_params, { runtime }) => ({
      lineage: await runtime.listWorktreeLineage(),
      workspaceLineage: await runtime.listWorkspaceLineage(),
      // Older desktops ignore it, so these children stay standalone there.
      crossStoreLineage: runtime.listCrossStoreLineage(),
      // Paired clients name this store by it when linking a child on another machine.
      installationId: await runtime.readStoreInstallationId()
    })
  }),
  defineMethod({
    name: 'worktree.resolveCallerParent',
    ...notShared('workspace'),
    params: WorktreeResolveCallerParent,
    handler: async (params, { runtime }) =>
      await runtime.resolveCallerParentForAnotherStore(
        params,
        await readCallerStoreInstallationId(runtime.getRuntimeId(), getCanonicalUserDataPath())
      )
  }),
  WORKTREE_SHOW_METHOD,
  WORKTREE_SLEEP_METHOD,
  defineMethod({
    name: 'worktree.activate',
    ...notShared('workspace'),
    params: WorktreeActivate,
    handler: async (params, { runtime, clientKind, callerScope }) =>
      // Only mobile activation wakes host-renderer slept agents; preserve web/desktop behavior.
      runtime.activateManagedWorktree(params.worktree, {
        reader: callerScope,
        notifyClients: params.notifyClients !== false,
        clientKind,
        navigation: resolveRuntimeNavigationTarget({
          navigation: params.navigation,
          notifyClients: params.notifyClients,
          clientKind,
          defaultTarget: 'host'
        })
      })
  }),
  defineLayoutWriteMethod({
    name: 'worktree.create',
    ...notShared('workspace'),
    params: WorktreeCreate,
    handler: async (params, context) =>
      // Mobile and CLI retries share clientMutationId; return the same pending/created worktree. Callers without keys run plainly.
      context.runtime.dedupeWorktreeCreate(
        worktreeCreateDedupeOptions(params, context.pairedDeviceId),
        async () => {
          const { runtime } = context
          const repo = await runtime.showRepo(worktreeCreateRepoSelector(params))
          const automationProvenance =
            resolveAutomationWorkspaceProvenance({
              authority: runtime,
              repoSelector: params.repo,
              repo,
              request: params.automationProvenanceRequest,
              ignoreUnknownAutomation: true
            }) ??
            resolveClientAutomationWorkspaceProvenance({
              authority: runtime,
              provenance: params.clientAutomationProvenance
            })
          // Reserve provenance before create for recovery, but release failed reservations so retry is safe.
          try {
            const result = await createWorktreeWithStartupAgent(
              runtime,
              buildManagedWorktreeCreateArgs(
                params,
                {
                  automationProvenance,
                  cliProvenance: buildCliWorkspaceProvenance(params.cliProvenanceRequest, {
                    startupAgent: params.startupAgent ?? params.createdWithAgent,
                    createdAt: Date.now()
                  }),
                  creatorProvenance: resolveRpcWorkspaceCreatorProvenance(context)
                },
                context
              )
            )
            finishAutomationWorkspaceProvenanceRequest(params.automationProvenanceRequest)
            // Create notification already bumped generation; stamp the catalog containing the new worktree.
            const stamped = { ...result, catalogVersion: getLocalWorktreeCatalogVersion(repo.id) }
            // Agent callers need a stable target without duplicate terminal-list layout entries.
            return params.startupAgent && result.startupTerminal?.handle
              ? { ...stamped, agentTerminalHandle: result.startupTerminal.handle }
              : stamped
          } catch (error) {
            releaseAutomationWorkspaceProvenanceRequest(params.automationProvenanceRequest)
            throw error
          }
        }
      )
  }),
  WORKTREE_PROVISIONED_ROOT_METHOD,
  defineMethod({
    name: 'worktree.prefetchCreateBase',
    ...notShared('workspace'),
    params: WorktreePrefetchCreateBase,
    handler: async (params, { runtime }) => {
      await runtime.prefetchManagedWorktreeCreateBase({
        repoSelector: params.repo,
        baseBranch: params.baseBranch
      })
      return null
    }
  }),
  WORKTREE_SET_METHOD,
  defineMethod({
    name: 'worktree.persistSortOrder',
    ...notShared('workspace'),
    params: WorktreeSortOrder,
    handler: async (params, { runtime }) =>
      runtime.persistManagedWorktreeSortOrder(params.orderedIds, params.hostIds)
  }),
  defineMethod({
    name: 'worktree.resolvePrBase',
    ...notShared('workspace'),
    params: WorktreeResolvePrBase,
    handler: async (params, { runtime }) =>
      runtime.resolveManagedPrBase({
        repoSelector: params.repo,
        prNumber: params.prNumber,
        headRefName: params.headRefName,
        baseRefName: params.baseRefName,
        isCrossRepository: params.isCrossRepository,
        wakeWslDistro: params.wakeWslDistro
      })
  }),
  defineMethod({
    name: 'worktree.resolveMrBase',
    ...notShared('workspace'),
    params: WorktreeResolveMrBase,
    handler: async (params, { runtime }) =>
      runtime.resolveManagedMrBase({
        repoSelector: params.repo,
        mrIid: params.mrIid,
        sourceBranch: params.sourceBranch,
        targetBranch: params.targetBranch,
        isCrossRepository: params.isCrossRepository,
        wakeWslDistro: params.wakeWslDistro
      })
  }),
  defineMethod({
    name: 'worktree.rm',
    ...notShared('workspace'),
    params: WorktreeRemoveRequest,
    handler: async ({ worktree, ...request }, context) => {
      const { runtime } = context
      if (typeof worktree !== 'string' && worktree.runtimeId !== runtime.getRuntimeId()) {
        throw new Error('The workspace host changed before removal. Refresh and try again.')
      }
      const selector = typeof worktree === 'string' ? worktree : worktree.selector
      const params = { ...request, worktree: selector }
      assertCanAnswerCallerFirst(params)
      if (runtime.ownsRecipeWorkspaceRemoval?.(params)) {
        return runtime.removeRecipeWorkspace(params)
      }
      // Translate a paired client's runtime-local host spelling before host-qualified reads.
      const hostId = resolvePairedCallerHostId(() => runtime.listRepos(), selector, params.hostId)
      // Parse id: selectors for repo stamping; resolving again scans and rejects ids shared by hosts. Leave other selectors unstamped.
      const explicitWorktreeId = getExplicitWorktreeIdSelector(selector)
      const repoId = explicitWorktreeId ? splitWorktreeId(explicitWorktreeId)?.repoId : undefined
      const remove = (beforeCallerStop?: BeforeCallerStop) =>
        queueWorkspaceDelete(
          runtime,
          selector,
          hostId,
          params,
          () => runtime.resolveWorktreeRemovalTarget(selector, hostId),
          (target, removal) => {
            const options = {
              ...removal,
              resolvedTarget: target,
              waitForBackgroundRemoval: waitsForWorktreeRemoval(context, params),
              ...(beforeCallerStop ? { beforeCallerStop } : {})
            }
            return params.approvedNestedWorktrees
              ? runtime.removeManagedWorktreeWithNested(
                  `id:${target.id}`,
                  params.approvedNestedWorktrees,
                  options
                )
              : runtime.removeManagedWorktree(`id:${target.id}`, options)
          }
        )
      const outcome = await removeAnsweringCallerFirst(params, selector, remove)
      if (outcome.kind === 'accepted') {
        return { ...outcome.fields, removed: false, removing: true, stopsCaller: true as const }
      }
      const result = outcome.result
      return {
        removed: result.removing !== true && result.replacementCheckoutAtPath !== true,
        ...result,
        ...(repoId ? { catalogVersion: getLocalWorktreeCatalogVersion(repoId) } : {})
      }
    }
  }),
  defineMethod({
    name: 'worktree.previewNestedRemoval',
    ...notShared('workspace'),
    params: WorktreePreviewNestedRemoval,
    handler: async (params, { runtime }) =>
      runtime.previewNestedManagedWorktreeRemoval(
        params.worktree,
        resolvePairedCallerHostId(() => runtime.listRepos(), params.worktree, params.hostId)
      )
  }),
  defineMethod({
    name: 'worktree.forceDeleteBranch',
    ...notShared('workspace'),
    params: WorktreeForceDeleteBranch,
    handler: async (params, { runtime }) => {
      const hostId = resolvePairedCallerHostId(
        () => runtime.listRepos(),
        params.worktree,
        params.hostId
      )
      return hostId
        ? runtime.forceDeletePreservedBranch(
            params.worktree,
            params.branchName,
            params.expectedHead,
            hostId
          )
        : runtime.forceDeletePreservedBranch(
            params.worktree,
            params.branchName,
            params.expectedHead
          )
    }
  })
]
