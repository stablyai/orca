import { showWorktreeCreateWarningToast } from './worktree-create-warning-toast'
import { reviewSetupTrustMismatch, warnSetupNotChecked } from './created-worktree-setup-trust'
import { runtimeRpcTargetForAuthorityKey } from '@/runtime/rpc/targets/runtime-client-target'
import { repoHostId } from '../listing/worktree-host-ownership'
import {
  isUnresolvedOwnerHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { adoptFromEndpoint } from '../../../host-catalog/endpoint-catalog-adoption'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'
import { pickClientWorktreeCreateSettings } from './client-worktree-create-settings'
import {
  CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS,
  getClientWorktreeCreateCandidate,
  getGeneratedWorktreeCreateRetryCandidate,
  isRetryableWorktreeCreateConflict
} from '../../../../../../shared/new-workspace/worktree-create-retry-policy'
import { assertRuntimeEnvironmentCapability } from '../../../../runtime/rpc/compatibility/runtime-capability-proof'
import { runtimeTargetSupportsCapability } from '../../../../runtime/rpc/compatibility/runtime-target-capability'
import { runtimeTargetForRepoOwner } from '@/lib/workspace/ownership/repo-runtime-owner'
import {
  WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY,
  WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY
} from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { showCreatedWorktreeBaseRefNotices } from '@/components/sidebar/workspace-creation/base-ref-update/created-worktree-base-ref-notices'
import { applyCreatedWorktree } from './created-worktree-state-merge'
import {
  localCompanionSetupApprovals,
  type CreateWorktreeCall,
  type WorktreeCreateRequest
} from './worktree-create-payload'
import { pickClientHookSettings } from './client-hook-settings'
import { repoMatchesHostIdentity } from '../../../repos/repo-host-identity'
import { holdCreatedSidebarWorkspace } from '@/store/workspaces/sidebar-feed/sidebar-pending-layer'
import { resolveCreateCrossStoreParent } from './worktree-create-cross-store-parent'
import { runCreateAttempt } from './worktree-create-attempt'
import type { RuntimeStatuses } from '../../runtime-status/views/runtime-status-owner'
import {
  lostRequestedParent,
  notifyWorktreeParentDropped,
  resolveWorktreeCreateParent
} from './worktree-create-parent-pick'

/** The create body; `callState` is the store as it was when the caller invoked createWorktree. */
export type CreateWorktreeBody = (
  callState: AppState,
  call: CreateWorktreeCall
) => ReturnType<WorktreeSlice['createWorktree']>

export function createCreateWorktree(
  set: AppStoreSet,
  get: AppStoreGet,
  readStatuses: () => RuntimeStatuses
): CreateWorktreeBody {
  return async (callState, call) => {
    const { repoId, name, setupDecision = 'inherit', branchNameOverride, options } = call
    const request: WorktreeCreateRequest = { ...call, setupDecision }
    // Reads before the first await use the call-time store, as when this body was eager.
    let parentState = callState
    try {
      // Why: manual sort is user-authored order; stamp new workspaces at the top rather than relying on sortOrder fallback.
      const manualOrder = callState.sortBy === 'manual' ? Date.now() : undefined
      if (isUnresolvedOwnerHostId(options?.executionHostId)) {
        // Why: the direct-SSH fallback below would otherwise create it on this machine.
        throw new Error('The workspace host is unresolved. Choose a host and retry.')
      }
      // Direct SSH still uses desktop IPC; paired runtimes use their captured environment.
      const target = options?.executionHostId
        ? (runtimeRpcTargetForAuthorityKey(options.executionHostId) ?? { kind: 'local' as const })
        : runtimeTargetForRepoOwner(callState, repoId)
      if (!target) {
        throw new Error('The project host is unresolved. Choose a host and retry.')
      }
      const creationHostId = adoptFromEndpoint(target, {
        kind: 'createdWorktree',
        requestedHostId: options?.executionHostId,
        resolveOwnHostId: () => repoHostId(callState, repoId)
      })
      const createSettings = get().settings
      // Runtime creates run on the host, whose store never saw this machine's local Settings scripts.
      // Why: Settings edits land on the desktop-owned row, not the destination runtime's catalog copy.
      const pickCurrentHookSettings = () =>
        target.kind === 'environment'
          ? pickClientHookSettings(
              (
                get().repos.find((repo) =>
                  repoMatchesHostIdentity(repo, repoId, LOCAL_EXECUTION_HOST_ID)
                ) ??
                get().repos.find((repo) => repoMatchesHostIdentity(repo, repoId, creationHostId))
              )?.hookSettings
            )
          : { warnings: [] as string[] }
      const pickedHookSettings = pickCurrentHookSettings()
      const clientHookSettings = pickedHookSettings.hookSettings
      let hookWarningsShown = false
      let hookWarnings = pickedHookSettings.warnings
      const onHookSettingsAccepted = (): void => {
        if (hookWarningsShown) {
          return
        }
        hookWarningsShown = true
        for (const warning of hookWarnings) {
          showWorktreeCreateWarningToast({ warning })
        }
      }
      const refreshHookSettings =
        target.kind === 'environment'
          ? () => {
              const picked = pickCurrentHookSettings()
              hookWarnings = picked.warnings
              return {
                hookSettings: picked.hookSettings,
                ...(picked.warnings.length > 0 ? { onAccepted: onHookSettingsAccepted } : {})
              }
            }
          : undefined
      if (creationHostId === 'local' && setupDecision !== 'skip') {
        request.companionSetupApprovals = localCompanionSetupApprovals(get(), repoId)
      }
      if (options?.branchIntent === 'create-exact') {
        if (options.provisionedRoot) {
          throw new Error('An exact-name create cannot adopt a provisioned root.')
        }
        // The caller checked this host's capability; another await here would let the active parent drift.
        request.branchIntent = 'create-exact'
      } else if (options?.branchIntent) {
        const capability =
          options.branchIntent === 'open-existing-v2'
            ? WORKTREE_OPEN_EXISTING_BRANCH_V2_REQUEST_RUNTIME_CAPABILITY
            : options.branchIntent === 'create-new'
              ? WORKTREE_OPEN_EXISTING_BRANCH_V2_RUNTIME_CAPABILITY
              : WORKTREE_OPEN_EXISTING_BRANCH_RUNTIME_CAPABILITY
        if (!(await runtimeTargetSupportsCapability(target, capability))) {
          throw new Error(
            'Update Orca on the workspace host to reuse a branch or explicitly create a separate branch.'
          )
        }
        request.branchIntent = options.branchIntent
        parentState = get()
      }
      // Why outside the retry loop: a branch-name conflict retry must not re-warn about the same dropped pick.
      const parent = resolveWorktreeCreateParent(
        parentState,
        options?.parentWorktreeId,
        creationHostId,
        repoId,
        options?.submittedActiveWorkspace
      )
      let warnedParentDropped = false
      const warnParentDroppedOnce = (): void => {
        if (warnedParentDropped) {
          return
        }
        warnedParentDropped = true
        notifyWorktreeParentDropped(get(), parent)
      }
      if (parent.staleBeforeCreate) {
        warnParentDroppedOnce()
      }
      const crossStoreParent = await resolveCreateCrossStoreParent(get(), readStatuses(), target, {
        pick: parent,
        requestedParentWorktreeId: options?.parentWorktreeId,
        note: options?.note,
        warnParentDropped: warnParentDroppedOnce
      })
      if (
        target.kind === 'environment' &&
        (options?.linkedWorkItem?.provider === 'jira' ||
          options?.linkedTaskSourceContext?.provider === 'jira')
      ) {
        await assertRuntimeEnvironmentCapability(
          target.environmentId,
          WORKTREE_LINKED_WORK_ITEM_CONTEXT_RUNTIME_CAPABILITY,
          'Update the remote runtime to link Jira'
        )
      }
      if (
        options?.provisionedRoot &&
        target.kind === 'environment' &&
        options.provisionedRoot.executionHostId !== toRuntimeExecutionHostId(target.environmentId)
      ) {
        throw new Error("The provisioned root's host does not match the workspace host.")
      }
      for (let attempt = 0; attempt < CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS; attempt += 1) {
        try {
          const outcome = await runCreateAttempt(
            request,
            {
              name: options?.nameWasGenerated
                ? getGeneratedWorktreeCreateRetryCandidate(name, attempt)
                : getClientWorktreeCreateCandidate(name, attempt),
              // Why: older runtimes reject exact PR branch overrides on collision, so retry both branch and worktree names.
              branchNameOverride: branchNameOverride
                ? getClientWorktreeCreateCandidate(branchNameOverride, attempt)
                : undefined,
              parentWorkspace: parent.parentWorkspace,
              ...crossStoreParent,
              manualOrder
            },
            target,
            pickClientWorktreeCreateSettings(createSettings),
            clientHookSettings,
            onHookSettingsAccepted,
            refreshHookSettings
          )
          if (lostRequestedParent(outcome, parent, target)) {
            warnParentDroppedOnce()
          }
          const adoptedWorktree = applyCreatedWorktree(set, repoId, outcome.result, creationHostId)
          const created = get().getKnownWorktreeById(outcome.result.worktree.id, creationHostId)
          if (created) {
            holdCreatedSidebarWorkspace({ worktree: created })
          }
          const { result } = outcome
          showWorktreeCreateWarningToast(result)
          reviewSetupTrustMismatch(
            get,
            repoId,
            creationHostId,
            result,
            target,
            options?.hookTrustContext
          )
          // After a mismatch the host did read a script, and the review above offers it.
          if (options?.setupNotChecked && !result.setupTrustMismatch) {
            warnSetupNotChecked(get(), repoId, creationHostId, options.setupNotChecked)
          }
          showCreatedWorktreeBaseRefNotices(result, target, creationHostId, get)
          return { ...result, worktree: adoptedWorktree }
        } catch (error) {
          const message = errorMessage(error)
          const shouldRetry =
            request.branchIntent !== 'open-existing-v2' &&
            request.branchIntent !== 'create-exact' &&
            isRetryableWorktreeCreateConflict(message)
          if (!shouldRetry || attempt === CLIENT_WORKTREE_CREATE_MAX_ATTEMPTS - 1) {
            throw error
          }
        }
      }

      throw new Error('Failed to create worktree after retrying branch conflicts.')
    } catch (err) {
      console.error('Failed to create worktree:', err)
      throw err
    }
  }
}
