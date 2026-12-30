import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import {
  deleteLostContact,
  observeTerminals,
  runWorkspaceLifecycleCommand,
  workspaceLifecycleKey
} from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { keptCheckoutCertainty } from '../../../shared/worktree/create-types'
import { PreflightWorktreeLockError } from '../../../shared/worktree/removal/removal'
import type { WorkspaceCleanupEvaluation } from '../../../shared/workspace-cleanup/workspace-cleanup-evaluation'
import { isFolderRepo } from '#shared/repository/repo-kind'
import {
  WORKSPACE_CLEANUP_ROW_IGNORED_FILE_LIMIT,
  type WorkspaceCleanupRunRow
} from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { tagCleanupFailure } from '../../telemetry/bot-cleanup-outcomes'
import {
  collectWorktreeBotItemsCleanupQuery,
  readBotItemsCleanupHolds
} from './scan/workspace-cleanup-bot-item-holds'
import {
  hasBotOrchestrationHold,
  readBotOrchestrationSnapshot,
  type BotOrchestrationSnapshot
} from './scan/workspace-cleanup-bot-orchestration'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-run-evidence'
import type { BotAutomationIndex } from './scan/workspace-cleanup-bot-holds'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { mayWorktreeWorkStartDistro } from '../../git/worktrees/catalog/worktree-list-from-records'
import {
  confirmedStoppedDistro,
  distroKeptStopped
} from '../../git/worktrees/catalog/worktree-stopped-distro'
import type { VerifiedMergedBranchHead } from '../../git/worktrees/worktree-operation-options'
import { worktreeBaseRefFamily } from '../../../shared/worktree/base-refs/base-ref'
import { readWorktreeMetaForHost } from '../../persistence/host-qualified-worktree-meta'
import { openWorkElsewhereBlocker, readCleanupOpenWork } from './workspace-cleanup-open-work'
import {
  readWorkspaceCleanupPostTeardownEvidence,
  readWorkspaceCleanupRemovalEvidence
} from './workspace-cleanup-terminal-activity'
import {
  evaluateWithCleanupBlocker,
  withCleanupHostBlockers
} from './workspace-cleanup-host-evidence'
import { listCompanionCheckouts } from './scan/workspace-cleanup-companion-checkouts'
import {
  inspectFolderTaskRootExtraFiles,
  listFolderTaskCleanupPaths,
  listFolderTaskMemberWorktreeIds
} from './scan/workspace-cleanup-folder-task'
import { checkCleanupHiddenEdits } from './scan/workspace-cleanup-git-evidence'
import { readCleanupSession } from './workspace-cleanup-session-evidence'

export function describeRemovalError(error: unknown): string {
  return errorMessage(error).split(/\r?\n/)[0] || 'Removal failed.'
}

export type RemovalOutcome = Pick<
  WorkspaceCleanupRunRow,
  | 'outcome'
  | 'reason'
  | 'keepCause'
  | 'waiting'
  | 'keptOnRecheck'
  | 'branchKept'
  | 'error'
  | 'blockingRepos'
  | 'extraRootFiles'
>

class WorkspaceCleanupHold extends Error {
  constructor(
    readonly keepCause: NonNullable<RemovalOutcome['keepCause']>,
    readonly details?: Pick<RemovalOutcome, 'blockingRepos' | 'extraRootFiles'>
  ) {
    super(keepCause)
  }
}

function assertNoOrchestrationHold(
  snapshot: BotOrchestrationSnapshot,
  worktreeIds: readonly string[]
): void {
  if (snapshot.status === 'unverified') {
    throw new WorkspaceCleanupHold('bot-storage-unverified')
  }
  if (
    snapshot.status === 'ok' &&
    worktreeIds.some((id) => hasBotOrchestrationHold(snapshot.byWorktreeId.get(id)))
  ) {
    throw new WorkspaceCleanupHold('bot-work-active')
  }
}

function matchesConfiguredBaseBranch(baseRef: string | undefined, branchName: string): boolean {
  const trimmed = baseRef?.trim()
  if (!trimmed) {
    return false
  }
  const lowerBranch = branchName.toLowerCase()
  const family = worktreeBaseRefFamily(trimmed)
  if (family !== null) {
    return family.toLowerCase() === lowerBranch
  }
  if (trimmed.startsWith('refs/')) {
    return false
  }
  const lowerRef = trimmed.toLowerCase()
  return lowerRef === lowerBranch || lowerRef.endsWith(`/${lowerBranch}`)
}

function readVerifiedMergedBranchHead(
  workspace: WorkspaceCleanupWorkspace
): VerifiedMergedBranchHead | undefined {
  const mergedReview = workspace.input.git.merge?.mergedReview
  if (!mergedReview?.containsHead || !mergedReview.headOid) {
    return undefined
  }
  const branchName = workspace.ref.branch.replace(/^refs\/heads\//, '').trim()
  const headOid = mergedReview.headOid.trim()
  if (
    !branchName ||
    branchName === 'HEAD' ||
    !isFullGitObjectId(headOid) ||
    matchesConfiguredBaseBranch(workspace.repo.worktreeBaseRef, branchName)
  ) {
    return undefined
  }
  return { branchName, headOid }
}

function assertCleanupRunning(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error('Cleanup stopped before removing this workspace.')
  }
}

async function assertUnattendedDistrosAwake(
  workspace: WorkspaceCleanupWorkspace,
  initialMembers: readonly TaskFolderMemberCheckout[] | undefined,
  isFolderProject: boolean
): Promise<void> {
  if (isFolderProject) {
    // Non-Git folder roots use the filesystem distro guard; Git-record probing fails on non-Git paths.
    for (const folderPath of [workspace.repo.path, workspace.ref.path]) {
      if (await distroKeptStopped(folderPath)) {
        const stopped = await confirmedStoppedDistro(folderPath)
        throw new WorkspaceCleanupHold(stopped ? 'wsl-stopped' : 'git-unknown')
      }
    }
    const gitMemberSourcePaths = (initialMembers ?? [])
      .filter((member) => member.kind === 'git')
      .map((member) => member.sourcePath)
    for (const repoPath of gitMemberSourcePaths) {
      const held = await mayWorktreeWorkStartDistro(repoPath)
      if (held) {
        throw new WorkspaceCleanupHold(held === 'stopped' ? 'wsl-stopped' : 'git-unknown')
      }
    }
    return
  }
  const held = await mayWorktreeWorkStartDistro(workspace.repo.path)
  if (held) {
    throw new WorkspaceCleanupHold(held === 'stopped' ? 'wsl-stopped' : 'git-unknown')
  }
}

async function assertFolderTerminalsStoppedAfterTeardown(args: {
  isFolderProject: boolean
  runtime: OrcaRuntimeService
  store: RuntimeStore
  workspace: WorkspaceCleanupWorkspace
  hostId: ExecutionHostId
  now: () => number
  signal: AbortSignal | undefined
}): Promise<void> {
  if (!args.isFolderProject) {
    return
  }
  const { worktreeId, path } = args.workspace.ref
  const members = readWorktreeMetaForHost(args.store, worktreeId, args.hostId)?.taskFolderMembers
  const evidence = await readWorkspaceCleanupPostTeardownEvidence(
    args.runtime,
    args.runtime.parts.overview,
    worktreeId,
    listFolderTaskCleanupPaths(path, members)
  )
  assertCleanupRunning(args.signal)
  if (!evidence) {
    throw new WorkspaceCleanupHold('terminal-unknown')
  }
  const evaluation = evaluateWithCleanupBlocker(
    withCleanupHostBlockers(
      args.workspace.input,
      evidence.summary,
      readCleanupSession(args.store, args.runtime, worktreeId)
    ),
    evidence.terminalBlocker,
    args.workspace.policy,
    args.now()
  )
  if (evaluation.action === 'keep') {
    throw new WorkspaceCleanupHold(evaluation.cause)
  }
}

async function recheckFolderTaskRootClean(args: {
  isFolderProject: boolean
  store: RuntimeStore
  worktreeId: string
  hostId: ExecutionHostId
  path: string
  signal: AbortSignal | undefined
}): Promise<void> {
  if (!args.isFolderProject) {
    return
  }
  const members =
    readWorktreeMetaForHost(args.store, args.worktreeId, args.hostId)?.taskFolderMembers ?? []
  const rootCheck = await inspectFolderTaskRootExtraFiles({
    taskFolderRoot: args.path,
    members,
    signal: args.signal
  })
  assertCleanupRunning(args.signal)
  if (rootCheck.kind === 'extra-files') {
    throw new WorkspaceCleanupHold('extra-root-files', {
      extraRootFiles: {
        count: rootCheck.extraRootFiles.count,
        samplePaths: rootCheck.extraRootFiles.samplePaths.slice(
          0,
          WORKSPACE_CLEANUP_ROW_IGNORED_FILE_LIMIT
        ),
        complete: rootCheck.extraRootFiles.complete
      }
    })
  }
  if (rootCheck.kind === 'wsl-stopped') {
    throw new WorkspaceCleanupHold('wsl-stopped')
  }
  if (rootCheck.kind === 'unreadable') {
    throw new WorkspaceCleanupHold('git-unknown')
  }
}

async function checkHiddenCheckoutEdits(args: {
  isFolderProject: boolean
  workspace: WorkspaceCleanupWorkspace
  members: TaskFolderMemberCheckout[] | undefined
  signal: AbortSignal | undefined
  unattended: boolean | undefined
}): Promise<void> {
  const { isFolderProject, workspace, members, signal, unattended } = args
  const companions = listCompanionCheckouts({
    path: workspace.ref.path,
    taskFolderMembers: members
  })
  const checkouts: { path: string; folder: string | undefined; primary: boolean }[] =
    companions.map(({ member }) => ({
      path: member.checkoutPath,
      folder: member.relativePath,
      primary: false
    }))
  if (!isFolderProject && !workspace.input.git.missingCheckout) {
    checkouts.push({ path: workspace.ref.path, folder: undefined, primary: true })
  }
  for (const checkout of checkouts) {
    const hidden = await checkCleanupHiddenEdits(checkout.path, {
      signal,
      primary: checkout.primary,
      unattended
    })
    assertCleanupRunning(signal)
    if (hidden) {
      throw new WorkspaceCleanupHold(
        hidden,
        checkout.folder ? { blockingRepos: [checkout.folder] } : undefined
      )
    }
  }
}

export async function deleteCheckedWorkspace(args: {
  runtime: OrcaRuntimeService
  store: RuntimeStore
  workspace: WorkspaceCleanupWorkspace
  recheck: Extract<WorkspaceCleanupEvaluation, { action: 'delete' | 'archive' }>
  readAutomationIndex: () => BotAutomationIndex
  now: () => number
  /** Nobody asked for this run: `git worktree remove` looks into every linked folder, so it waits. */
  unattended?: boolean
  signal?: AbortSignal
}): Promise<RemovalOutcome> {
  const { runtime, store, workspace, recheck, readAutomationIndex, now, signal } = args
  const { worktreeId, repoId, path, executionHostId } = workspace.ref
  const selector = `id:${worktreeId}`
  const isFolderProject = isFolderRepo(workspace.repo)
  // Cleanup only collects checkouts owned by this execution host.
  const hostId = executionHostId ?? LOCAL_EXECUTION_HOST_ID
  const run = async (): Promise<RemovalOutcome> => {
    assertCleanupRunning(signal)
    const initialMembers = readWorktreeMetaForHost(store, worktreeId, hostId)?.taskFolderMembers
    if (args.unattended) {
      await assertUnattendedDistrosAwake(workspace, initialMembers, isFolderProject)
    }
    const orchIds = [worktreeId, ...listFolderTaskMemberWorktreeIds(initialMembers)]
    const readOrchestration = () =>
      readBotOrchestrationSnapshot({
        getOrchestrationDb: () => runtime.parts.orchestration.getExistingOrchestrationDb(),
        worktreeIds: orchIds,
        bots: [],
        records: null
      })
    const queryFor = (orchestrationSnapshot: BotOrchestrationSnapshot) =>
      collectWorktreeBotItemsCleanupQuery({
        store,
        prCache: store.getGitHubCache().pr,
        worktrees: [workspace.ref],
        repos: new Map([[repoId, workspace.repo]]),
        orchestrationSnapshot
      })
    const beforeItems = readOrchestration()
    assertNoOrchestrationHold(beforeItems, orchIds)
    const itemHost = runtime.parts.bots.botItems
    const itemProfile = itemHost ? getProfileUserDataPath() : undefined
    const itemWrites = itemHost?.itemWrites.value
    const checkedQuery = queryFor(beforeItems)
    const items = await readBotItemsCleanupHolds({
      ...checkedQuery,
      existingStore: itemHost ? () => itemHost.existingStore(false) : undefined
    })
    assertCleanupRunning(signal)
    if (items.status === 'unverified') {
      throw new WorkspaceCleanupHold('bot-storage-unverified')
    }
    if (items.status === 'ok') {
      if (items.dispatches.size || items.prsLower.size || items.automations.size) {
        throw new WorkspaceCleanupHold('bot-work-active')
      }
      if (
        items.heldWorktreePaths.has(path) ||
        initialMembers?.some((member) => items.heldWorktreePaths.has(member.checkoutPath))
      ) {
        throw new WorkspaceCleanupHold('bot-workspace-shared')
      }
    }
    // Verify that neither the worker's item snapshot nor its lookup keys changed across the await.
    const current = readOrchestration()
    assertNoOrchestrationHold(current, orchIds)
    if (
      JSON.stringify(checkedQuery) !== JSON.stringify(queryFor(current)) ||
      runtime.parts.bots.botItems !== itemHost ||
      itemHost?.itemWrites.value !== itemWrites ||
      (itemHost && itemProfile !== getProfileUserDataPath())
    ) {
      throw new WorkspaceCleanupHold('bot-storage-unverified')
    }
    const automationIndex = readAutomationIndex()
    if (automationIndex.status === 'unverified') {
      throw new WorkspaceCleanupHold('bot-storage-unverified')
    }
    if (automationIndex.recurringTargetWorktreeIds.has(worktreeId)) {
      throw new WorkspaceCleanupHold('bot-workspace-shared')
    }
    const readOpenWorkBlocker = async () =>
      openWorkElsewhereBlocker(
        store,
        workspace.ref,
        await readCleanupOpenWork(runtime, store, signal)
      )
    const recheckFolderTaskRoot = () =>
      recheckFolderTaskRootClean({ isFolderProject, store, worktreeId, hostId, path, signal })
    // A terminal can resume while removal waits for its turn and does its Git checks; read it again last.
    const beforePtyStop = async (): Promise<void> => {
      const members = readWorktreeMetaForHost(store, worktreeId, hostId)?.taskFolderMembers
      await checkHiddenCheckoutEdits({
        isFolderProject,
        workspace,
        members,
        signal,
        unattended: args.unattended
      })
      await recheckFolderTaskRoot()
      const openWorkBlocker = await readOpenWorkBlocker()
      const evidence = await readWorkspaceCleanupRemovalEvidence(
        runtime,
        runtime.parts.overview,
        worktreeId,
        isFolderProject ? listFolderTaskCleanupPaths(path, members) : undefined
      )
      assertCleanupRunning(signal)
      if (!evidence) {
        throw new WorkspaceCleanupHold('terminal-unknown')
      }
      const evaluation = evaluateWithCleanupBlocker(
        withCleanupHostBlockers(
          workspace.input,
          evidence.summary,
          readCleanupSession(store, runtime, worktreeId)
        ),
        evidence.terminalBlocker ?? openWorkBlocker,
        workspace.policy,
        now()
      )
      if (evaluation.action === 'keep') {
        throw new WorkspaceCleanupHold(evaluation.cause)
      }
      // An open dispatch can keep an idle terminal alive without changing its process evidence.
      assertNoOrchestrationHold(readOrchestration(), orchIds)
    }
    // A tab moved away during the stops was not stopped with the rest.
    const afterPtyStop = async (): Promise<void> => {
      const blocker = await readOpenWorkBlocker()
      if (blocker) {
        throw new WorkspaceCleanupHold(
          blocker === 'active-workspace' ? blocker : 'terminal-unknown'
        )
      }
      await assertFolderTerminalsStoppedAfterTeardown({
        isFolderProject,
        runtime,
        store,
        workspace,
        hostId,
        now,
        signal
      })
      await recheckFolderTaskRoot()
    }
    if (recheck.action === 'archive') {
      const archived = await runtime.parts.workspaces.archiveManagedWorktree(selector, {
        hostId,
        beforePtyStop,
        afterPtyStop
      })
      return { outcome: 'archived', reason: recheck.reason, branchKept: archived.branch }
    }
    // Never forced: Git's dirty-checkout refusal, or removal's own clean recheck for submodule checkouts, stays the last guard.
    // Missing checkouts take stale-registration removal, which intentionally preserves local branches.
    const verifiedMergedBranch =
      isFolderProject || workspace.input.git.missingCheckout
        ? undefined
        : readVerifiedMergedBranchHead(workspace)
    const result = await runtime.parts.workspaces.removeManagedWorktree(selector, {
      hostId,
      waitForBackgroundRemoval: true,
      beforePtyStop,
      ...(isFolderProject ? { keepCompanionChanges: true } : {}),
      ...(workspace.input.git.missingCheckout
        ? { requireMissingCheckout: true }
        : { afterPtyStop }),
      ...(verifiedMergedBranch ? { verifiedMergedBranch } : {})
    })
    if (result.replacementCheckoutAtPath) {
      const unconfirmed = keptCheckoutCertainty(result) === 'unconfirmed'
      const error = unconfirmed
        ? "Couldn't check with Git, so cleanup didn't finish."
        : 'A replacement checkout appeared at this path, so the workspace was kept.'
      return tagCleanupFailure(
        { outcome: 'failed', reason: recheck.reason, error },
        unconfirmed ? 'checkout_unconfirmed' : 'replacement_checkout'
      )
    }
    return {
      outcome: 'removed',
      reason: recheck.reason,
      ...(result.preservedBranch ? { branchKept: result.preservedBranch.branchName } : {})
    }
  }
  try {
    assertCleanupRunning(signal)
    return await runWorkspaceLifecycleCommand(
      runtime.parts.workspaces.workspaceLifecycle,
      workspaceLifecycleKey(hostId, worktreeId),
      {
        kind: 'delete',
        run,
        lostContact: deleteLostContact,
        observe: observeTerminals(runtime, selector),
        // A manual removal must not join a cleanup that can be vetoed.
        delete: {
          key: `cleanup:${recheck.action}${workspace.input.git.missingCheckout ? ':missing' : ''}`,
          force: false,
          label: worktreeId
        }
      }
    )
  } catch (error) {
    // A veto must reject the queued command so it does not settle as a completed deletion.
    if (error instanceof PreflightWorktreeLockError) {
      return { outcome: 'kept', keepCause: 'locked-by-git', keptOnRecheck: true }
    }
    if (error instanceof WorkspaceCleanupHold) {
      return {
        outcome: 'kept',
        keepCause: error.keepCause,
        keptOnRecheck: true,
        ...error.details
      }
    }
    return tagCleanupFailure(
      { outcome: 'failed', error: describeRemovalError(error) },
      signal?.aborted ? 'aborted' : 'removal_failed'
    )
  }
}
