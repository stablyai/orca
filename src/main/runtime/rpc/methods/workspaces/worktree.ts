import { guardedCleanup } from '../../../../workspaces/removal/cleanup-preflight'
import { notPendingMessage } from '../../../../../shared/git/branches/preserved-branch-force-delete-refusal'
import { readCallerStoreInstallationId } from '../../../hosts/platform-probe/host-descriptor'
import { getCanonicalUserDataPath } from '../../../../persistence/loading-store/user-data-path'
import {
  finishAutomationWorkspaceProvenanceRequest,
  releaseAutomationWorkspaceProvenanceRequest,
  resolveAutomationWorkspaceProvenance,
  resolveClientAutomationWorkspaceProvenance
} from '../../../../automations/ownership/workspace-provenance'
import { getLocalWorktreeCatalogVersion } from '../../../../workspaces/catalog/local-worktree-scan-generation'
import { buildCliWorkspaceProvenance } from '../../../../../shared/worktree/creation/cli-workspace-provenance'
import { createWorktreeWithStartupAgent } from '../../../../agent-launch/startup-agent-worktree-create'
import { notShared, defineMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { buildManagedWorktreeCreateArgs, worktreeCreateRepoSelector } from './worktree-create-args'
import { isAgentCommand } from '../../callers/agent-command'
import {
  creationPlaces,
  refuseStartInStoppedDistro,
  removalPlaces
} from './agent-start-stopped-distro'
import { resolvePairedCallerHostId } from '../pairing/paired-caller-host-id'
import { resolveRpcWorkspaceCreatorProvenance } from '../../callers/workspace-creator-context'
import {
  WorktreeCreate,
  WorktreePrefetchCreateBase
} from '../../../../../shared/rpc-contract/workspaces/worktree-create-params'
import {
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
import { WORKTREE_CATALOG_METHODS, worktreeRemovalReply } from './worktree-catalog-methods'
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
import { WORKTREE_ACTIVATE_METHOD } from './worktree-activate-method'
import { WORKTREE_SET_METHOD } from './worktree-set-method'
import { runApprovedCreatedWorktreeSetup } from '../../../workspaces/creation/created-worktree-approved-setup'
import { worktreeCreateDedupeOptions } from '../../../workspaces/creation/worktree-create-idempotency'
import { MEMBER_FILTERED } from '../../callers/rpc-method-callers'

function removalSelector(
  worktree: string | { selector: string; runtimeId: string },
  host: { getRuntimeId(): string },
  branchName?: string
): string {
  if (typeof worktree === 'string') {
    return worktree
  }
  if (worktree.runtimeId !== host.getRuntimeId()) {
    throw new Error(
      branchName
        ? notPendingMessage(branchName)
        : 'The workspace host changed before removal. Refresh and try again.'
    )
  }
  return worktree.selector
}

export const WORKTREE_METHODS = [
  ...WORKTREE_CATALOG_METHODS,
  defineMethod({
    name: 'worktree.teardownMissingTerminals',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeTeardownMissingTerminalsParams,
    handler: async (params, { runtime }) =>
      runtime.parts.workspaceRemoval.teardownMissingManagedWorktreeTerminals(
        params.repo,
        params.worktreeIds,
        params.connectionId
      )
  }),
  defineMethod({
    name: 'worktree.runApprovedSetup',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeRunApprovedSetup,
    handler: async (params, { runtime }) =>
      runApprovedCreatedWorktreeSetup(
        runtime,
        runtime.parts.workspaceCreation,
        params.worktree,
        params.approvedSetupHash,
        { wslUserAct: true }
      )
  }),
  defineMethod({
    name: 'worktree.lineageList',
    ...notShared('workspace'),
    // The Bots section lists the workspaces a bot's workers made from its home.
    callers: { phone: 'execution-host', teammate: MEMBER_FILTERED },
    params: null,
    handler: async (_params, { runtime }) => ({
      lineage: await runtime.parts.projects.listWorktreeLineage(),
      workspaceLineage: await runtime.parts.projects.listWorkspaceLineage(),
      // Older desktops ignore it, so these children stay standalone there.
      crossStoreLineage: runtime.parts.catalog.listCrossStoreLineage(),
      // Paired clients name this store by it when linking a child on another machine.
      installationId: await runtime.parts.host.readStoreInstallationId()
    })
  }),
  defineMethod({
    name: 'worktree.resolveCallerParent',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorktreeResolveCallerParent,
    handler: async (params, { runtime }) =>
      await runtime.parts.projects.resolveCallerParentForAnotherStore(
        params,
        await readCallerStoreInstallationId(
          runtime.parts.host.getRuntimeId(),
          getCanonicalUserDataPath()
        )
      )
  }),
  WORKTREE_SHOW_METHOD,
  WORKTREE_SLEEP_METHOD,
  WORKTREE_ACTIVATE_METHOD,
  defineLayoutWriteMethod({
    name: 'worktree.create',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'activatesOnlyForCaller' }
    },
    params: WorktreeCreate,
    handler: async (params, context) =>
      // Mobile and CLI retries share clientMutationId; return the same pending/created worktree. Callers without keys run plainly.
      context.runtime.parts.workspaceCreation.dedupeWorktreeCreate(
        worktreeCreateDedupeOptions(params, context.pairedDeviceId),
        async () => {
          const { runtime } = context
          const repoSelector = worktreeCreateRepoSelector(params)
          if (await isAgentCommand(context)) {
            await refuseStartInStoppedDistro('This worktree would be in', () =>
              creationPlaces(runtime, repoSelector)
            )
          }
          const repo = await runtime.showRepo(repoSelector)
          const automationProvenance =
            resolveAutomationWorkspaceProvenance({
              authority: runtime.parts.commands.automations,
              repoSelector: params.repo,
              repo,
              request: params.automationProvenanceRequest,
              ignoreUnknownAutomation: true
            }) ??
            resolveClientAutomationWorkspaceProvenance({
              authority: runtime.parts.commands.automations,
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
        },
        (result) => result.worktree.id
      )
  }),
  WORKTREE_PROVISIONED_ROOT_METHOD,
  defineMethod({
    name: 'worktree.prefetchCreateBase',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreePrefetchCreateBase,
    handler: async (params, { runtime }) => {
      await runtime.parts.workspaces.prefetchManagedWorktreeCreateBase({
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
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorktreeSortOrder,
    handler: async (params, { runtime }) =>
      runtime.parts.workspaces.persistManagedWorktreeSortOrder(params.orderedIds, params.hostIds)
  }),
  defineMethod({
    name: 'worktree.resolvePrBase',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeResolvePrBase,
    handler: async (params, { runtime }) =>
      runtime.parts.workspaces.resolveManagedPrBase({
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeResolveMrBase,
    handler: async (params, { runtime }) =>
      runtime.parts.workspaces.resolveManagedMrBase({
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeRemoveRequest,
    handler: async ({ worktree, supportsManualBranchRetry: manualRetry, ...request }, context) => {
      const { runtime } = context
      const selector = removalSelector(worktree, runtime.parts.host)
      const params = {
        ...request,
        worktree: selector,
        keepCompanionChanges:
          request.force && (context.clientKind === 'mobile' || request.keepCompanionChanges)
      }
      assertCanAnswerCallerFirst(params)
      if (params.preconditions) {
        const conditions = params.preconditions
        if (
          params.destroyHost ||
          params.approvedNestedWorktrees ||
          runtime.parts.workspaces.ownsRecipeWorkspaceRemoval(params)
        ) {
          throw new Error('invalid_argument')
        }
        const host = resolvePairedCallerHostId(
          () => runtime.parts.catalog.listRepos(),
          selector,
          params.hostId
        )
        if (host && host !== 'local') {
          throw new Error('invalid_argument')
        }
        let stopped: number | undefined
        const outcome = queueWorkspaceDelete(
          runtime,
          selector,
          host,
          params,
          () => runtime.parts.workspaces.resolveWorktreeRemovalTarget(selector, host),
          (target, removal) =>
            guardedCleanup(
              runtime,
              'worktree.rm',
              `id:${target.id}`,
              conditions,
              (id, beforePtyStop) =>
                runtime.parts.workspaces.removeManagedWorktree(`id:${id}`, {
                  ...removal,
                  resolvedTarget: target,
                  waitForBackgroundRemoval: true,
                  deleteBranch: conditions.expectReleasedDispatch ? false : params.deleteBranch,
                  onStopped: (count) => {
                    stopped = (stopped ?? 0) + count
                  },
                  beforePtyStop
                }),
              params.replyBeforeCallerStop,
              context,
              target.instanceId ?? target.registered?.instanceId
            )
        ).then((result) => ({
          kind: 'finished' as const,
          result: { ...result, ...(stopped !== undefined ? { stopped } : {}) }
        }))
        return worktreeRemovalReply(context, worktree, request.hostId, outcome)
      }
      if (runtime.parts.workspaces.ownsRecipeWorkspaceRemoval(params)) {
        return runtime.parts.workspaces.removeRecipeWorkspace(params)
      }
      // Translate a paired client's runtime-local host spelling before host-qualified reads.
      const resolvedHostId = resolvePairedCallerHostId(
        () => runtime.parts.catalog.listRepos(),
        params.worktree,
        params.hostId
      )
      if (await isAgentCommand(context)) {
        await refuseStartInStoppedDistro('This workspace is in', () =>
          removalPlaces(runtime, params.worktree, resolvedHostId)
        )
      }
      const remove = (beforeCallerStop?: BeforeCallerStop) =>
        queueWorkspaceDelete(
          runtime,
          params.worktree,
          resolvedHostId,
          params,
          () =>
            runtime.parts.workspaces.resolveWorktreeRemovalTarget(params.worktree, resolvedHostId),
          (target, removal) => {
            const options = {
              ...removal,
              resolvedTarget: target,
              waitForBackgroundRemoval: waitsForWorktreeRemoval(context, params),
              ...(beforeCallerStop ? { beforeCallerStop } : {})
            }
            return params.approvedNestedWorktrees
              ? runtime.parts.workspaceRemoval.nestedWorktreeRemoval.remove(
                  `id:${target.id}`,
                  params.approvedNestedWorktrees,
                  options
                )
              : runtime.parts.workspaces.removeManagedWorktree(`id:${target.id}`, options)
          }
        )
      const outcome = removeAnsweringCallerFirst(params, selector, remove)
      return worktreeRemovalReply(context, worktree, request.hostId, outcome, manualRetry)
    }
  }),
  defineMethod({
    name: 'worktree.previewNestedRemoval',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreePreviewNestedRemoval,
    handler: async (params, { runtime }) =>
      runtime.parts.workspaceRemoval.nestedWorktreeRemoval.preview(
        params.worktree,
        resolvePairedCallerHostId(
          () => runtime.parts.catalog.listRepos(),
          params.worktree,
          params.hostId
        )
      )
  }),
  defineMethod({
    name: 'worktree.forceDeleteBranch',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorktreeForceDeleteBranch,
    handler: async ({ worktree, branchName, expectedHead, hostId }, { runtime }) => {
      const selector = removalSelector(worktree, runtime.parts.host, branchName)
      const owner = resolvePairedCallerHostId(
        () => runtime.parts.catalog.listRepos(),
        selector,
        hostId
      )
      return runtime.parts.workspaceRemoval.preservedBranchCleanup.forceDelete(
        selector,
        branchName,
        expectedHead,
        owner,
        typeof worktree === 'string' ? undefined : worktree.cleanupId
      )
    }
  })
]
