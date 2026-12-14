import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { getLocalWorktreeCatalogVersion } from '../../../workspaces/catalog/local-worktree-scan-generation'
import {
  keptForCheckoutAtPath,
  type RemoveWorktreeResult
} from '../../../../shared/worktree/create-types'
import {
  StructuredSessionTeardownRefusedError,
  type WorktreeRemovalRefusedReply
} from '../../../../shared/worktree/removal/structured-session-teardown-refusal'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { withWorktreeSpan } from '../../../observability/instrumentation'
import { hasActiveTraceSink } from '../../../observability/tracer'
import {
  applyWorktreeRemovalSpanAttributes,
  getWorktreeRemovalOrigin,
  runWithWorktreeRemovalOrigin,
  worktreeRemovalOriginFromWindowSender
} from '../../../observability/worktree-removal-trace'
import { resolveFullWindowSender } from '../../session-write-trace'
import { areWorktreePathsEqual } from '../../../git/worktrees/catalog/worktree-path-comparison'
import { parseWorktreeId } from '../paths/worktree-logic'
import type { RemoveWorktreeArgs } from '../ipc-context-schemas'
import type { WorktreeIpcContext } from '../worktree-ipc-context'
import { executeWorktreeRemoval } from './execute-worktree-removal'
import {
  previewNestedWorktreeRemoval,
  removeApprovedNestedWorktrees
} from './nested-worktree-removal'
import {
  getWorktreeRemovalInFlightKey,
  getWorktreeRemovalOptionsKey
} from './worktree-removal-coordinator'
import { resolveRepoForExecutionHost } from '../repo-host-ownership'
import { withNestedPreservedBranches } from '../../../workspaces/removal/nested-worktree-removal-plan'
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
  ipc: IpcHandleRegistrar = ipcMain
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

  const remove = async (args: RemoveWorktreeArgs): Promise<RemoveWorktreeResult> => {
    const { repoId, worktreePath } = parseWorktreeId(args.worktreeId)
    const repo = resolveRepoForExecutionHost(store, repoId, args.hostId)
    if (!repo) {
      throw new Error(`Repo not found: ${repoId}`)
    }
    assertWslMoveRepoWritable(store, repo)
    // Legacy callers omit hostId; the resolved repo supplies removal ownership.
    const removalHostId = getRepoExecutionHostId(repo)
    if (!args.approvedNestedWorktrees) {
      context.runtime.assertNoLiveChildWorker(args.worktreeId, removalHostId)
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
    const removal = withWorktreeSpan({ stage: 'remove', path: worktreePath }, async (span) => {
      applyWorktreeRemovalSpanAttributes(span, getWorktreeRemovalOrigin(), 'remove')
      const nested = args.approvedNestedWorktrees
        ? await removeApprovedNestedWorktrees({
            context,
            repo,
            worktreePath,
            hostId: removalHostId,
            removalArgs: args,
            remove
          })
        : { preserved: [] }
      if (nested.replacementCheckoutAtPath) {
        return {
          ...keptForCheckoutAtPath(nested),
          ...(nested.preserved.length > 0 ? { nestedPreservedBranches: nested.preserved } : {}),
          catalogVersion: getLocalWorktreeCatalogVersion(repoId)
        }
      }
      const nestedPreservedBranches = nested.preserved
      const expectedCheckout = args.approvedNestedWorktrees?.find((item) =>
        areWorktreePathsEqual(item.path, worktreePath)
      )
      const executionArgs = expectedCheckout ? { ...args, expectedCheckout } : args
      const accept = async (): Promise<RemoveWorktreeResult> => {
        // Another client may acquire removal while this request waits for acceptance.
        if (waitForPendingWorktreeRemoval(args.worktreeId, removalHostId)) {
          await waitForWorktreeRemovalAcceptance(args.worktreeId, removalHostId)
          return { removing: true }
        }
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
        throw withNestedPreservedBranches(error, nestedPreservedBranches)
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
        ...(nestedPreservedBranches.length > 0 ? { nestedPreservedBranches } : {}),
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
      event,
      args: RemoveWorktreeArgs
    ): Promise<RemoveWorktreeResult | WorktreeRemovalRefusedReply> => {
      const origin = hasActiveTraceSink()
        ? worktreeRemovalOriginFromWindowSender(resolveFullWindowSender(event))
        : undefined
      const repo = resolveRepoForExecutionHost(
        store,
        parseWorktreeId(args.worktreeId).repoId,
        args.hostId
      )
      try {
        return await (repo
          ? runWorkspaceLifecycleCommand(
              context.runtime.workspaceLifecycle,
              workspaceLifecycleKey(getRepoExecutionHostId(repo), args.worktreeId),
              {
                kind: 'delete',
                run: () => runWithWorktreeRemovalOrigin(origin, () => remove(args)),
                lostContact: deleteLostContact,
                observe: observeTerminals(context.runtime, `id:${args.worktreeId}`),
                delete: {
                  key: getWorktreeRemovalOptionsKey(args),
                  force: args.allowUnverifiedPtyStop === true,
                  label: args.worktreeId
                }
              }
            )
          : runWithWorktreeRemovalOrigin(origin, () => remove(args)))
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
