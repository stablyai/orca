import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { getLocalWorktreeCatalogVersion } from '../../../workspaces/catalog/local-worktree-scan-generation'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import {
  StructuredSessionTeardownRefusedError,
  type WorktreeRemovalRefusedReply
} from '#shared/worktree/removal/structured-session-teardown-refusal'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { withWorktreeSpan } from '../../../observability/instrumentation'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { parseWorktreeId } from '../../../workspaces/paths/worktree-logic'
import type { RemoveWorktreeArgs } from '../../../workspaces/removal/execution/worktree-removal-request'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { executeWorktreeRemoval } from '../../../workspaces/removal/execution/execute-worktree-removal'
import { assertNotPerforceCopyGenericRemoval } from '../../../../shared/worktree/perforce-copy-worktree'
import {
  previewNestedWorktreeRemoval,
  removeApprovedNestedWorktrees
} from '../../../workspaces/removal/execution/nested-worktree-removal'
import {
  getWorktreeRemovalInFlightKey,
  getWorktreeRemovalOptionsKey
} from '../../../workspaces/removal/execution/worktree-removal-coordinator'
import { settleTerminalServiceForRemoval } from '../../../workspaces/removal/execution/worktree-removal-ownership'
import { resolveRepoForExecutionHost } from '../../../workspaces/removal/repo-host-ownership'
import {
  withNestedBranchContext,
  type NestedWorktreeChildrenRemovalResult
} from '../../../workspaces/removal/nested-worktree-removal-plan'
import {
  finishAcceptedWorktreeRemoval,
  waitForPendingWorktreeRemoval,
  waitForWorktreeRemovalAcceptance
} from '../../../workspaces/removal/worktree-background-removal'
import { runSerializedWorktreeRemovalAcceptance } from '../../../workspaces/removal/worktree-removal-acceptance-queue'
import { assertWslMoveRepoWritable } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  deleteLostContact,
  observeTerminals,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { worktreeHostIdentity } from '../../../persistence/worktree-meta-host-identity'

export function registerWorktreeRemovalHandlers(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar
): void {
  const { store, options, worktreeRemovalsInFlight } = context

  ipc.handle('worktrees:previewNestedRemoval', async (_event, args: RemoveWorktreeArgs) => {
    const { repoId, worktreePath } = parseWorktreeId(args.worktreeId)
    const repo = resolveRepoForExecutionHost(store, repoId, args.hostId)
    if (!repo) {
      throw new Error(`Repo not found: ${repoId}`)
    }
    return previewNestedWorktreeRemoval(context, repo, worktreePath, getRepoExecutionHostId(repo))
  })

  const remove = async (request: RemoveWorktreeArgs): Promise<RemoveWorktreeResult> => {
    const args = await settleTerminalServiceForRemoval(context, request)
    const { repoId, worktreePath } = parseWorktreeId(args.worktreeId)
    const repo = resolveRepoForExecutionHost(store, repoId, args.hostId)
    if (!repo) {
      throw new Error(`Repo not found: ${repoId}`)
    }
    assertWslMoveRepoWritable(store, repo)
    // Legacy callers omit hostId; the resolved repo supplies removal ownership.
    const removalHostId = getRepoExecutionHostId(repo)
    if (!args.approvedNestedWorktrees) {
      context.runtime.parts.workspaces.assertNoLiveChildWorker(args.worktreeId, removalHostId)
    }
    const pending = waitForPendingWorktreeRemoval(args.worktreeId, removalHostId)
    if (pending) {
      return { ...(await pending), catalogVersion: getLocalWorktreeCatalogVersion(repoId) }
    }
    const inFlightKey = getWorktreeRemovalInFlightKey(args.worktreeId, removalHostId)
    const optionsKey = getWorktreeRemovalOptionsKey(args)
    const inFlightRemoval = worktreeRemovalsInFlight.get(inFlightKey)
    if (inFlightRemoval) {
      if (inFlightRemoval.optionsKey === optionsKey) {
        return inFlightRemoval.promise
      }
      throw new Error(`Worktree deletion already in progress: ${args.worktreeId}`)
    }

    // Coalesce concurrent UI requests so only one operation touches Git and disk.
    const removal = withWorktreeSpan({ stage: 'remove', path: worktreePath }, async () => {
      const nested: NestedWorktreeChildrenRemovalResult = args.approvedNestedWorktrees
        ? await removeApprovedNestedWorktrees({
            context,
            repo,
            worktreePath,
            hostId: removalHostId,
            removalArgs: args,
            remove
          })
        : {}
      if (nested.replacementCheckoutAtPath) {
        return {
          ...nested,
          catalogVersion: getLocalWorktreeCatalogVersion(repoId)
        }
      }
      const expectedCheckout = args.approvedNestedWorktrees?.find((item) =>
        areWorktreePathsEqual(item.path, worktreePath)
      )
      // The reviewed plan, not the list behind it, says which checkout the person saw.
      const executionArgs = expectedCheckout
        ? { ...args, expectedCheckout, shownCheckoutId: expectedCheckout.checkoutId }
        : args
      const accept = async (): Promise<RemoveWorktreeResult> => {
        // Another client may acquire removal while this request waits for acceptance.
        if (waitForPendingWorktreeRemoval(args.worktreeId, removalHostId)) {
          await waitForWorktreeRemovalAcceptance(args.worktreeId, removalHostId)
          return { removing: true }
        }
        assertNotPerforceCopyGenericRemoval(repo, args.worktreeId)
        return executeWorktreeRemoval(
          context,
          executionArgs,
          repo,
          repoId,
          worktreePath,
          removalHostId
        )
      }
      // Read before the purge drops the row; listeners hear `removed` after it.
      const removedIdentity = worktreeHostIdentity(store, args.worktreeId, removalHostId)
      let accepted: RemoveWorktreeResult
      let result: RemoveWorktreeResult
      try {
        accepted = await (repo.connectionId
          ? accept()
          : runSerializedWorktreeRemovalAcceptance(repo.path, accept))
        result = await finishAcceptedWorktreeRemoval(accepted, args.worktreeId, removalHostId)
      } catch (error) {
        throw withNestedBranchContext(error, nested)
      }
      if (!accepted.removing && !result.replacementCheckoutAtPath) {
        options?.onWorktreeLifecycle?.({
          kind: 'removed',
          worktreeId: args.worktreeId,
          path: worktreePath,
          ...removedIdentity
        })
      }
      // Stamp inside the shared promise so coalesced callers receive the same resulting catalog.
      return {
        ...result,
        ...nested,
        catalogVersion: getLocalWorktreeCatalogVersion(repoId)
      }
    })
    worktreeRemovalsInFlight.set(inFlightKey, { optionsKey, promise: removal })
    try {
      return await removal
    } finally {
      if (worktreeRemovalsInFlight.get(inFlightKey)?.promise === removal) {
        worktreeRemovalsInFlight.delete(inFlightKey)
      }
    }
  }
  ipc.handle(
    'worktrees:remove',
    async (
      _event,
      args: RemoveWorktreeArgs
    ): Promise<RemoveWorktreeResult | WorktreeRemovalRefusedReply> => {
      const repo = resolveRepoForExecutionHost(
        store,
        parseWorktreeId(args.worktreeId).repoId,
        args.hostId
      )
      try {
        return await (repo
          ? runWorkspaceLifecycleCommand(
              context.runtime.parts.workspaces.workspaceLifecycle,
              workspaceLifecycleKey(getRepoExecutionHostId(repo), args.worktreeId),
              {
                kind: 'delete',
                run: () => remove(args),
                lostContact: deleteLostContact,
                observe: observeTerminals(context.runtime, `id:${args.worktreeId}`),
                delete: {
                  key: getWorktreeRemovalOptionsKey(args),
                  force: args.allowUnverifiedPtyStop === true,
                  label: args.worktreeId
                }
              }
            )
          : remove(args))
      } catch (error) {
        // Electron forwards only the message; the refusal's proof must cross as data.
        if (error instanceof StructuredSessionTeardownRefusedError) {
          return { refused: error.data, message: error.message }
        }
        throw error
      }
    }
  )
}
