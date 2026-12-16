import { dirtyEditorWorktreeIds } from './workspace-cleanup-host-evidence'
import { worktreeIdentityKey } from '../../../shared/worktree/id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'

import {
  keepFolderWorkspaceSiblings,
  type WorkspaceCleanupEvaluation,
  type WorkspaceCleanupFolderVerdict
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRunRow } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import {
  deleteCheckedWorkspace,
  describeRemovalError,
  type RemovalOutcome
} from './workspace-cleanup-checked-deletion'
import {
  collectWorkspaceCleanupWorkspaces,
  type WorkspaceCleanupWorkspace
} from './workspace-cleanup-run-evidence'
import {
  readPairedFolderChildren,
  type PairedFolderChildren
} from './workspace-cleanup-paired-folder-children'
import { decideWorkspaceCleanup } from './workspace-cleanup-host-verdict'
import { keptRunOutcome } from './workspace-cleanup-run-summary'
import { createWorkspaceCleanupDiscardGuard } from './workspace-cleanup-discard-guard'
import {
  createBotUsageLimitHoldChecker,
  type BotUsageLimitHoldChecker
} from './workspace-cleanup-bot-usage-limit'
import {
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './workspace-cleanup-bot-holds'

/** Every workspace's verdict, in order; a folder workspace's worktrees go together or not at all. */
export async function decideWorkspaceCleanups(
  runtime: OrcaRuntimeService,
  workspaces: readonly WorkspaceCleanupWorkspace[],
  now: number,
  options?: {
    readPairedFolderChildren?: () => Promise<PairedFolderChildren>
    store?: RuntimeStore
    signal?: AbortSignal
    usageLimitChecker?: BotUsageLimitHoldChecker | null
    maxColdUsageLimitReads?: number
  }
): Promise<WorkspaceCleanupEvaluation[]> {
  const store = options?.store ?? null
  const localUsageLimitChecker =
    options?.usageLimitChecker === undefined && store
      ? createBotUsageLimitHoldChecker({
          store,
          signal: options?.signal,
          maxColdReads: options?.maxColdUsageLimitReads
        })
      : null
  const usageLimitChecker =
    options?.usageLimitChecker !== undefined ? options.usageLimitChecker : localUsageLimitChecker
  try {
    const verdicts: WorkspaceCleanupFolderVerdict[] = []
    for (const workspace of workspaces) {
      verdicts.push({
        identity: workspace.identity,
        folderSiblings: workspace.folderSiblings,
        evaluation: await decideWorkspaceCleanup(runtime, workspace, now, usageLimitChecker)
      })
    }
    const evaluations = keepFolderWorkspaceSiblings(verdicts)
    const candidateLocalFolders = new Set<string>()
    for (let i = 0; i < workspaces.length; i++) {
      const folderKey = workspaces[i].localFolderKey
      if (folderKey && evaluations[i].action !== 'keep') {
        candidateLocalFolders.add(folderKey)
      }
    }
    if (candidateLocalFolders.size === 0 || workspaces.length === 0) {
      return evaluations
    }
    const readPaired = options?.readPairedFolderChildren ?? workspaces[0].readPairedFolderChildren
    const heldFolders = await workspaces[0].findPairedHeldFolders(candidateLocalFolders, readPaired)
    if (heldFolders.size === 0) {
      return evaluations
    }
    return evaluations.map((evaluation, index) => {
      const folderKey = workspaces[index].localFolderKey
      return evaluation.action !== 'keep' && folderKey && heldFolders.has(folderKey)
        ? { action: 'keep', cause: 'folder-workspace-sibling', reason: evaluation.reason }
        : evaluation
    })
  } finally {
    localUsageLimitChecker?.dispose()
  }
}

export type CleanupRemovalTarget<TRef> = {
  workspace: WorkspaceCleanupWorkspace
  ref: TRef
  reason: NonNullable<WorkspaceCleanupRunRow['reason']>
}

type FolderRecheckResult =
  | { kind: 'failed'; error: string }
  | {
      kind: 'checked'
      allGoing: boolean
      byId: Map<
        string,
        { workspace: WorkspaceCleanupWorkspace; evaluation: WorkspaceCleanupEvaluation }
      >
    }

/** Re-checks independent workspaces one at a time and each local folder group once (with a fresh
 * paired-server read), while strictly preserving the caller's deepest-path-first removal order. */
export async function removeWorkspacesForCleanup<TRef>(args: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  globalRules: () => WorkspaceCleanupRules
  removals: readonly CleanupRemovalTarget<TRef>[]
  now: () => number
  readAutomationIndex?: () => BotAutomationIndex
  expectedBranches?: Readonly<Record<string, string>>
  signal?: AbortSignal
}): Promise<
  { ref: TRef; reason: NonNullable<WorkspaceCleanupRunRow['reason']>; outcome: RemovalOutcome }[]
> {
  const { runtime, store, removals, signal } = args
  const localAutomationIndex = args.readAutomationIndex
    ? null
    : createPassBotAutomationIndex(store, runtime)
  const readAutomationIndex = args.readAutomationIndex ?? localAutomationIndex!.read
  // Rechecks target already-selected removals, so cold reads must not cap out and hold them unverified.
  const usageLimitChecker = createBotUsageLimitHoldChecker({
    store,
    signal,
    maxColdReads: Number.POSITIVE_INFINITY
  })
  try {
    const expectedIdsByFolder = new Map<string, string[]>()
    const expectedMissingCheckoutIds = new Set<string>()
    for (const { workspace } of removals) {
      if (workspace.input.git.missingCheckout === true) {
        expectedMissingCheckoutIds.add(workspace.ref.worktreeId)
      }
      const folderKey = workspace.localFolderKey
      if (folderKey) {
        const ids = expectedIdsByFolder.get(folderKey) ?? []
        ids.push(workspace.ref.worktreeId)
        expectedIdsByFolder.set(folderKey, ids)
      }
    }
    const folderRechecks = new Map<string, FolderRecheckResult>()
    const results: {
      ref: TRef
      reason: NonNullable<WorkspaceCleanupRunRow['reason']>
      outcome: RemovalOutcome
    }[] = []
    for (const { workspace, ref, reason } of removals) {
      if (signal?.aborted) {
        break
      }
      const folderKey = workspace.localFolderKey
      let check = folderKey ? folderRechecks.get(folderKey) : undefined
      if (!check) {
        try {
          const fresh = await collectWorkspaceCleanupWorkspaces({
            store,
            runtime,
            globalRules: args.globalRules(),
            now: args.now(),
            reviewNow: args.now,
            ...(folderKey
              ? { folderKey }
              : { worktreeId: workspace.ref.worktreeId, withFolderSiblings: false }),
            // Always re-read connected paired servers before removal so newly attached members hold the folder.
            readPairedFolderChildren: () => readPairedFolderChildren(runtime),
            readAutomationIndex,
            signal
          })
          const evaluations = await decideWorkspaceCleanups(runtime, fresh, args.now(), {
            store,
            signal,
            usageLimitChecker
          })
          const byId = new Map(
            fresh.map((candidate, i) => [
              candidate.ref.worktreeId,
              { workspace: candidate, evaluation: evaluations[i] }
            ])
          )
          const expectedIds = folderKey
            ? (expectedIdsByFolder.get(folderKey) ?? [])
            : [workspace.ref.worktreeId]
          const allGoing =
            fresh.length > 0 &&
            evaluations.every((entry) => entry.action !== 'keep') &&
            (!args.expectedBranches ||
              fresh.every(
                (candidate) =>
                  !(candidate.ref.worktreeId in args.expectedBranches!) ||
                  candidate.ref.branch === args.expectedBranches![candidate.ref.worktreeId]
              )) &&
            expectedIds.every((id) => {
              const entry = byId.get(id)
              return (
                entry !== undefined &&
                entry.evaluation.action !== 'keep' &&
                (!expectedMissingCheckoutIds.has(id) ||
                  entry.workspace.input.git.missingCheckout === true)
              )
            })
          check = { kind: 'checked', allGoing, byId }
        } catch (error) {
          check = { kind: 'failed', error: describeRemovalError(error) }
        }
        if (folderKey) {
          folderRechecks.set(folderKey, check)
        }
      }
      if (check.kind === 'failed') {
        results.push({ ref, reason, outcome: { outcome: 'failed', error: check.error } })
        continue
      }
      const entry = check.byId.get(workspace.ref.worktreeId)
      const reappeared =
        workspace.input.git.missingCheckout === true &&
        entry?.workspace.input.git.missingCheckout !== true
      if (!check.allGoing || !entry || entry.evaluation.action === 'keep' || reappeared) {
        const outcome: RemovalOutcome =
          !entry || reappeared
            ? { outcome: 'kept', keepCause: 'git-unknown', keptOnRecheck: true }
            : entry.evaluation.action === 'keep'
              ? { ...keptRunOutcome(entry.evaluation), keptOnRecheck: true }
              : { outcome: 'kept', keepCause: 'folder-workspace-sibling', keptOnRecheck: true }
        results.push({ ref, reason, outcome })
        continue
      }
      const outcome = await deleteCheckedWorkspace({
        runtime,
        store,
        workspace: entry.workspace,
        recheck: entry.evaluation,
        readAutomationIndex,
        now: args.now,
        signal,
        verifyDiscard: createWorkspaceCleanupDiscardGuard({
          heldNow: () =>
            !store.getWorktreeMetaForHost ||
            store.getWorktreeMetaForHost(workspace.ref.worktreeId, LOCAL_EXECUTION_HOST_ID)
              ?.isPinned === true ||
            dirtyEditorWorktreeIds(store, runtime).has(
              worktreeIdentityKey(workspace.ref.worktreeId)
            ),
          workspace: entry.workspace,
          now: args.now,
          signal,
          readCurrent: () =>
            collectWorkspaceCleanupWorkspaces({
              store,
              runtime,
              globalRules: args.globalRules(),
              now: args.now(),
              reviewNow: args.now,
              worktreeId: workspace.ref.worktreeId,
              withFolderSiblings: true,
              readPairedFolderChildren: () => readPairedFolderChildren(runtime),
              readAutomationIndex,
              signal
            }),
          decide: (current) =>
            decideWorkspaceCleanups(runtime, current, args.now(), {
              store,
              signal,
              usageLimitChecker
            })
        })
      })
      if (folderKey && outcome.outcome !== 'removed' && outcome.outcome !== 'archived') {
        folderRechecks.delete(folderKey)
      }
      results.push({ ref, reason, outcome })
    }
    return results
  } finally {
    usageLimitChecker.dispose()
    localAutomationIndex?.dispose()
  }
}
