import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getEffectiveHooksAsync } from '../../workspace-hooks/hooks'
import {
  evaluateWorkspaceCleanup,
  keepFolderWorkspaceSiblings,
  type WorkspaceCleanupEvaluation,
  type WorkspaceCleanupFolderVerdict
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupBlocker } from '#shared/workspace-cleanup/workspace-cleanup'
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
import * as paired from './workspace-cleanup-paired-folder-children'
import * as termAct from './workspace-cleanup-terminal-activity'
import { tagCleanupFailure } from '../../telemetry/bot-cleanup-outcomes'
import { evaluateWithCleanupBlocker } from './workspace-cleanup-host-evidence'
import { openWorkElsewhereBlocker, readCleanupOpenWork } from './workspace-cleanup-open-work'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { listFolderTaskCleanupPaths } from './scan/workspace-cleanup-folder-task'
import { keptRunOutcome, workspaceCleanupRowDetails } from './workspace-cleanup-run-summary'
import {
  createBotUsageLimitHoldChecker,
  type BotUsageLimitHoldChecker
} from './workspace-cleanup-bot-usage-limit'
import {
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './scan/workspace-cleanup-bot-holds'

/** The evaluator's verdict plus the checks only a live host can make; any doubt keeps the workspace. */
async function decideWorkspaceCleanup(
  runtime: OrcaRuntimeService,
  workspace: WorkspaceCleanupWorkspace,
  now: number,
  usageLimitChecker: BotUsageLimitHoldChecker | null,
  readOpenWorkBlocker?: (
    ref: WorkspaceCleanupWorkspace['ref']
  ) => Promise<WorkspaceCleanupBlocker | null>,
  store?: RuntimeStore | null
): Promise<WorkspaceCleanupEvaluation> {
  if (workspace.removing) {
    return { action: 'keep', cause: 'removing' }
  }
  const evaluation = evaluateWorkspaceCleanup(workspace.input, workspace.policy, now)
  if (evaluation.action === 'keep') {
    return evaluation
  }
  const { reason } = evaluation
  // An unattended run never runs repo scripts nobody approved, and never skips the teardown they do.
  // The checkout's own orca.yaml can add one the repo root lacks.
  if (
    (await getEffectiveHooksAsync(workspace.repo))?.scripts.archive ||
    (await getEffectiveHooksAsync(workspace.repo, workspace.ref.path))?.scripts.archive
  ) {
    return { action: 'keep', cause: 'archive-script', reason }
  }
  const folderTaskPaths =
    store && isFolderRepo(workspace.repo)
      ? listFolderTaskCleanupPaths(
          workspace.ref.path,
          readWorktreeMetaForHost(store, workspace.ref.worktreeId, LOCAL_EXECUTION_HOST_ID)
            ?.taskFolderMembers
        )
      : undefined
  const terminals = await termAct.readWorkspaceCleanupTerminalActivity(
    runtime,
    workspace.ref.worktreeId,
    workspace.paneAgentStates,
    folderTaskPaths
  )
  const terminalBlocker =
    termAct.TERMINAL_ACTIVITY_BLOCKER[terminals] ?? (await readOpenWorkBlocker?.(workspace.ref))
  if (terminalBlocker) {
    // Probed only for a would-remove verdict; the evaluator still owns the cause and its priority.
    return evaluateWithCleanupBlocker(workspace.input, terminalBlocker, workspace.policy, now)
  }
  // Cold usage-limit reads run ONLY after every cheaper blocker and live terminal check passed.
  if (usageLimitChecker) {
    const waitOutcome = await usageLimitChecker.checkWorkspace({
      worktreeId: workspace.ref.worktreeId,
      path: workspace.ref.path,
      repo: workspace.repo
    })
    if (waitOutcome !== 'none') {
      return evaluateWithCleanupBlocker(
        workspace.input,
        waitOutcome === 'waiting' ? 'bot-work-active' : 'bot-storage-unverified',
        workspace.policy,
        now
      )
    }
  }
  return evaluation
}

/** Every workspace's verdict, in order; a folder workspace's worktrees go together or not at all. */
export async function decideWorkspaceCleanups(
  runtime: OrcaRuntimeService,
  workspaces: readonly WorkspaceCleanupWorkspace[],
  now: number,
  options?: {
    readPairedFolderChildren?: () => Promise<paired.PairedFolderChildren>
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
  // Read once for all, and only when a workspace would otherwise go.
  let openWork: ReturnType<typeof readCleanupOpenWork> | undefined
  const readOpenWorkBlocker = store
    ? async (ref: WorkspaceCleanupWorkspace['ref']) => {
        openWork ??= readCleanupOpenWork(runtime, store, options?.signal)
        return openWorkElsewhereBlocker(store, ref, await openWork)
      }
    : undefined
  try {
    const verdicts: WorkspaceCleanupFolderVerdict[] = []
    for (const workspace of workspaces) {
      verdicts.push({
        identity: workspace.identity,
        folderSiblings: workspace.folderSiblings,
        evaluation: await decideWorkspaceCleanup(
          runtime,
          workspace,
          now,
          usageLimitChecker,
          readOpenWorkBlocker,
          store
        )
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
  | { kind: 'failed' | 'aborted'; error: string }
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
  unattended?: boolean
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
            readPairedFolderChildren: () => paired.readPairedFolderChildren(runtime),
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
          const kind = signal?.aborted ? 'aborted' : 'failed'
          check = { kind, error: describeRemovalError(error) }
        }
        if (folderKey) {
          folderRechecks.set(folderKey, check)
        }
      }
      if (check.kind !== 'checked') {
        const st = check.kind === 'aborted' || signal?.aborted ? 'aborted' : 'recheck_failed'
        results.push({
          ref,
          reason,
          outcome: tagCleanupFailure({ outcome: 'failed', error: check.error }, st)
        })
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
              ? {
                  ...keptRunOutcome(entry.evaluation),
                  ...workspaceCleanupRowDetails(
                    entry.workspace.input,
                    entry.evaluation,
                    entry.workspace.repo.displayName
                  ),
                  keptOnRecheck: true
                }
              : { outcome: 'kept', keepCause: 'folder-workspace-sibling', keptOnRecheck: true }
        results.push({ ref, reason, outcome })
        continue
      }
      const outcome = await deleteCheckedWorkspace({
        ...args,
        workspace: entry.workspace,
        recheck: entry.evaluation,
        readAutomationIndex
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
