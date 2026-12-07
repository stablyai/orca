import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getEffectiveHooksAsync } from '../../workspace-hooks/hooks'
import {
  evaluateWorkspaceCleanup,
  keepFolderWorkspaceSiblings,
  type WorkspaceCleanupEvaluation,
  type WorkspaceCleanupFolderVerdict
} from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import type { WorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorkspaceCleanupRunRow } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import {
  deleteCheckedWorkspace,
  describeRemovalError,
  mayBeJjWorkspace,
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
import { readWorkspaceCleanupTerminalActivity } from './workspace-cleanup-terminal-activity'
import { keptRunOutcome } from './workspace-cleanup-run-summary'
import {
  createBotUsageLimitHoldChecker,
  type BotUsageLimitHoldChecker
} from './workspace-cleanup-bot-usage-limit'
import {
  createPassBotAutomationIndex,
  type BotAutomationIndex
} from './workspace-cleanup-bot-holds'

/** The evaluator's verdict plus the checks only a live host can make; any doubt keeps the workspace. */
async function decideWorkspaceCleanup(
  runtime: OrcaRuntimeService,
  workspace: WorkspaceCleanupWorkspace,
  now: number,
  usageLimitChecker: BotUsageLimitHoldChecker | null,
  signal: AbortSignal | undefined
): Promise<WorkspaceCleanupEvaluation> {
  if (workspace.removing) {
    return { action: 'keep', cause: 'removing' }
  }
  const evaluation = evaluateWorkspaceCleanup(workspace.input, workspace.policy, now)
  if (evaluation.action === 'keep') {
    return evaluation
  }
  const { reason } = evaluation
  // Decided here, not only at deletion, so a jj checkout also keeps the rest of its folder group.
  if (await mayBeJjWorkspace(workspace.ref.path, signal)) {
    return { action: 'keep', cause: 'jujutsu-workspace', reason }
  }
  // An unattended run never runs repo scripts nobody approved, and never skips the teardown they do.
  // The checkout's own orca.yaml can add one the repo root lacks.
  if (
    (await getEffectiveHooksAsync(workspace.repo))?.scripts.archive ||
    (await getEffectiveHooksAsync(workspace.repo, workspace.ref.path))?.scripts.archive
  ) {
    return { action: 'keep', cause: 'archive-script', reason }
  }
  const terminals = await readWorkspaceCleanupTerminalActivity(
    runtime,
    workspace.ref.worktreeId,
    workspace.paneAgentStates
  )
  if (terminals !== 'idle') {
    // Probed only for a would-remove verdict; the evaluator still owns the cause and its priority.
    const blocker = terminals === 'running' ? 'running-terminal' : 'terminal-liveness-unknown'
    return evaluateWorkspaceCleanup(
      { ...workspace.input, blockers: [...workspace.input.blockers, blocker] },
      workspace.policy,
      now
    )
  }
  // Cold usage-limit reads run ONLY after every cheaper blocker and live terminal check passed.
  if (usageLimitChecker) {
    const waitOutcome = await usageLimitChecker.checkWorkspace({
      worktreeId: workspace.ref.worktreeId,
      path: workspace.ref.path,
      repo: workspace.repo
    })
    if (waitOutcome !== 'none') {
      const blocker = waitOutcome === 'waiting' ? 'bot-work-active' : 'bot-storage-unverified'
      return evaluateWorkspaceCleanup(
        { ...workspace.input, blockers: [...workspace.input.blockers, blocker] },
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
    readPairedFolderChildren?: () => Promise<PairedFolderChildren>
    store?: RuntimeStore
    signal?: AbortSignal
    usageLimitChecker?: BotUsageLimitHoldChecker | null
  }
): Promise<WorkspaceCleanupEvaluation[]> {
  const store = options?.store ?? null
  const localUsageLimitChecker =
    options?.usageLimitChecker === undefined && store
      ? createBotUsageLimitHoldChecker({ store, signal: options?.signal })
      : null
  const usageLimitChecker =
    options?.usageLimitChecker !== undefined ? options.usageLimitChecker : localUsageLimitChecker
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
          options?.signal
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
  | { kind: 'failed'; error: string }
  | {
      kind: 'checked'
      /** Cleared when a member turns out to be kept, so its folder siblings are kept too. */
      allGoing: boolean
      /** Members kept because they may be jj workspaces, found just before the first deletion. */
      jjHeld: Set<string>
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
  signal?: AbortSignal
}): Promise<
  { ref: TRef; reason: NonNullable<WorkspaceCleanupRunRow['reason']>; outcome: RemovalOutcome }[]
> {
  const { runtime, store, removals, signal } = args
  const localAutomationIndex = args.readAutomationIndex
    ? null
    : createPassBotAutomationIndex(store, runtime)
  const readAutomationIndex = args.readAutomationIndex ?? localAutomationIndex!.read
  // Share one event-invalidated usage-limit checker across the removal batch so open-chat indexing stays O(chats) and the cold-read cap applies globally.
  const usageLimitChecker = createBotUsageLimitHoldChecker({ store, signal })
  try {
    const expectedIdsByFolder = new Map<string, string[]>()
    for (const { workspace } of removals) {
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
            expectedIds.every((id) => {
              const entry = byId.get(id)?.evaluation
              return entry !== undefined && entry.action !== 'keep'
            })
          // Checked again for the whole group just before its first deletion, so a jj member found
          // after the decision still keeps every sibling, whichever one would be removed first.
          const jjHeld = new Set<string>()
          if (folderKey && allGoing) {
            // Every current member, including one that joined the folder after cleanup planned.
            for (const [id, { workspace: member }] of byId) {
              if (await mayBeJjWorkspace(member.ref.path, signal)) {
                jjHeld.add(id)
              }
            }
          }
          check = { kind: 'checked', allGoing: allGoing && jjHeld.size === 0, byId, jjHeld }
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
      if (!check.allGoing || !entry || entry.evaluation.action === 'keep') {
        const outcome: RemovalOutcome = !entry
          ? { outcome: 'kept', keepCause: 'git-unknown', keptOnRecheck: true }
          : entry.evaluation.action === 'keep'
            ? { ...keptRunOutcome(entry.evaluation), keptOnRecheck: true }
            : check.jjHeld.has(workspace.ref.worktreeId)
              ? { outcome: 'kept', keepCause: 'jujutsu-workspace', keptOnRecheck: true }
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
        signal
      })
      // A member kept at its own final check keeps the group's remaining members too.
      if (folderKey && outcome.outcome === 'kept') {
        check.allGoing = false
      }
      results.push({ ref, reason, outcome })
    }
    return results
  } finally {
    usageLimitChecker.dispose()
    localAutomationIndex?.dispose()
  }
}
