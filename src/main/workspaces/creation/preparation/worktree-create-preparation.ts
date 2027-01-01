import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  discardPreparationEntry,
  trackPreparationDiscard,
  releasePreparationObligation
} from './worktree-preparation-discard-retry'
import { worktreePreparationGit } from '../../../git/worktrees/creation/worktree-create-git-executor'
import { mkdir } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import type { ProjectRuntimeResolutionStore } from '../../execution-host/local-project-runtime-resolution'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import type {
  PreparedCheckoutMissReason,
  PreparedCheckoutOrigin,
  PreparedCheckoutReset
} from '#shared/worktree/creation/create-timing-vocabulary'
import type {
  AddWorktreeOptions,
  AddWorktreeResult
} from '../../../git/worktrees/worktree-operation-options'
import {
  _resetPreparationPoolForTests,
  startPreparation,
  type PreparationEntry
} from './worktree-create-preparation-pool'
import {
  releasePreparationClaim,
  type DeferredPreparation,
  type PreparationClaim
} from './worktree-create-preparation-claim-registry'
import {
  canonicalBaseRef,
  reservePreparation,
  type ReservedPreparation
} from './worktree-create-preparation-reservation'
import {
  PreparedCheckoutBranchConfigError,
  PreparedWorktreeFinalizationPendingError,
  finalizePreparedWorktree
} from '../../../git/worktrees/creation/worktree-create-preparation'
import { hasBranchConditionalConfigInclude } from '../../../git/worktrees/creation/worktree-cow-config-fingerprint'
import { warmCowTemplateInBackground } from '../../../git/worktrees/creation/worktree-cow-template'
import {
  getLocalProjectWorktreeGitOptions,
  getWorktreeCreationMirrorDistro
} from '../../execution-host/project-runtime-git-options'
import { getWorktreePathSettings } from '../../paths/worktree-logic'
import { resolveCreateWorkspaceRoot } from '../create-workspace-root'
import {
  recordPreparationConsume,
  resetPreparationConsumeHistoryForTests
} from './worktree-create-preparation-burst'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import { prepareUnlessDistroStopped } from './worktree-preparation-stopped-distro'
import { timePhase, type ConsumePreparedWorktreeArgs } from './worktree-preparation-consumption'

import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

export { hasPendingPreparations as hasPendingWorktreeCreatePreparations } from './worktree-create-preparation-pool'

/** Fire once in the create's outermost finally, after startup or any post-consume failure. */
export type PreparationRearmHolder = { fire: () => void }

export type PreparedWorktreeCreateAttempt =
  | {
      status: 'hit'
      retargeted: boolean
      reset: PreparedCheckoutReset
      origin: PreparedCheckoutOrigin
      buildMs: number
      idleMs: number
      result: AddWorktreeResult
      /** Run after materialization/startup completes, before returning the create result. */
      rearm: () => void
    }
  | { status: 'miss'; reason: PreparedCheckoutMissReason; rearm?: () => void }

export type WorktreePreparationStore = Omit<ProjectRuntimeResolutionStore, 'getSettings'> & {
  getRepoForHost: NonNullable<ProjectRuntimeResolutionStore['getRepoForHost']>
  getSettings(): Pick<
    Parameters<typeof getWorktreePathSettings>[1],
    'workspaceDir' | 'nestWorkspaces'
  > &
    ReturnType<NonNullable<ProjectRuntimeResolutionStore['getSettings']>>
}

export function prepareWorktreeCreateForRepo(
  store: WorktreePreparationStore,
  repo: Repo,
  baseBranch: string,
  beforeMaterialization?: Promise<void>
): Promise<void> {
  return worktreePreparationGit.run(() =>
    prepareWorktreeCreateInBackground(store, repo, baseBranch, beforeMaterialization)
  )
}

async function prepareWorktreeCreateInBackground(
  store: WorktreePreparationStore,
  repo: Repo,
  baseBranch: string,
  beforeMaterialization?: Promise<void>
): Promise<void> {
  if (!isRepoOnCatalogHost(repo) || isFolderRepo(repo)) {
    return
  }
  const options = getLocalProjectWorktreeGitOptions(store, repo)
  // Resolve WSL homes asynchronously with createLocalWorktree's mirror distro and root key.
  const mirrorDistro = getWorktreeCreationMirrorDistro(store, repo)
  const [workspaceRoot, canonicalBase, hasBranchInclude] = await Promise.all([
    resolveCreateWorkspaceRoot(
      repo,
      getWorktreePathSettings(repo, store.getSettings(), mirrorDistro)
    ),
    canonicalBaseRef(repo.path, baseBranch, options),
    hasBranchConditionalConfigInclude(repo.path, options)
  ])
  if (hasBranchInclude) {
    return
  }
  // Project removal already released this repo's checkouts; arming one now would orphan it.
  const canPrepare = (): boolean => {
    const current = store.getRepoForHost(repo.id, LOCAL_EXECUTION_HOST_ID)
    return Boolean(
      current &&
      isRepoOnCatalogHost(current) &&
      current.path === repo.path &&
      !isFolderRepo(current)
    )
  }
  if (!canPrepare()) {
    return
  }
  const args = {
    repoPath: repo.path,
    workspaceRoot,
    baseBranch,
    canonicalBase,
    options,
    beforeMaterialization,
    canPrepare
  }
  return prepareUnlessDistroStopped(args, startPreparation)
}

type ClaimedPreparation =
  | ({ status: 'claimed'; claimedAt: number } & ReservedPreparation)
  | { status: 'miss'; reason: PreparedCheckoutMissReason; rearm?: () => void }

async function claimPreparedWorktree(
  args: ConsumePreparedWorktreeArgs,
  options: AddWorktreeOptions
): Promise<ClaimedPreparation> {
  // Separate claim probes and drift checks from the plain-add duration on misses.
  const reserved = await timePhase(args, 'prepared_checkout_claim', () =>
    reservePreparation(args, options)
  )
  if (reserved.status === 'miss') {
    return reserved
  }
  const { entry, reservation } = reserved
  args.timing?.recordAdoptedPreparation(entry.activity.work)
  const claimedAt = performance.now()
  try {
    await timePhase(args, 'prepared_checkout_wait', () =>
      waitForPromiseWithSignal(entry.ready, options.signal)
    )
    entry.operation.complete()
    return { ...reserved, status: 'claimed', claimedAt }
  } catch {
    entry.operation.controller.abort()
    trackPreparationDiscard(worktreePreparationGit.run(() => discardPreparationEntry(entry)))
    if (options.signal?.aborted) {
      releaseClaimAfterCreate(reservation)()
      options.signal.throwIfAborted()
    }
    return { status: 'miss', reason: 'prepare_failed', rearm: releaseClaimAfterCreate(reservation) }
  }
}

function startDeferredPreparation(preparation: DeferredPreparation): void {
  const start = (args: DeferredPreparation['args']) => startPreparation(args, preparation.kind)
  void prepareUnlessDistroStopped(preparation.args, start).catch(() => {
    // A later create still has the normal add path if speculative preparation fails.
  })
}

function releaseClaimAfterCreate(reservation: PreparationClaim): () => void {
  return () => {
    for (const preparation of releasePreparationClaim(reservation).pendingPreparations) {
      startDeferredPreparation(preparation)
    }
  }
}

/** Defer replacement until startup finishes so its disk work does not compete with this create. */
function deferRearmPreparation(
  entry: PreparationEntry,
  reservation: PreparationClaim,
  baseBranch: string,
  canonicalBase: string
): () => void {
  const continuesBurst = recordPreparationConsume(entry.key)
  return () => {
    const { released, pendingPreparations } = releasePreparationClaim(reservation)
    if (!released) {
      return
    }
    const requestedBaseArmed = pendingPreparations.some(
      (preparation) => preparation.args.canonicalBase === canonicalBase
    )
    for (const preparation of pendingPreparations) {
      startDeferredPreparation(preparation)
    }
    if (continuesBurst && !requestedBaseArmed) {
      if (entry.canPrepare && !entry.canPrepare()) {
        return
      }
      // Sequence prepared checkout materialization behind template warming to avoid two concurrent full checkouts.
      const { repoPath, workspaceRoot, options, canPrepare } = entry
      const beforeMaterialization = warmCowTemplateInBackground(
        repoPath,
        workspaceRoot,
        canonicalBase,
        options
      )
      startDeferredPreparation({
        args: {
          repoPath,
          workspaceRoot,
          baseBranch,
          canonicalBase,
          options,
          canPrepare,
          beforeMaterialization
        },
        kind: 'automatic'
      })
    }
  }
}

export async function consumePreparedWorktreeCreate(
  args: ConsumePreparedWorktreeArgs
): Promise<PreparedWorktreeCreateAttempt> {
  const attempt = await attemptPreparedWorktreeCreate(args)
  args.timing?.recordPreparedCheckout(
    attempt.status === 'hit'
      ? {
          status: 'hit',
          reset: attempt.reset,
          origin: attempt.origin,
          buildMs: attempt.buildMs,
          idleMs: attempt.idleMs
        }
      : { status: 'miss', reason: attempt.reason }
  )
  return attempt
}

function preparedCheckoutReset(retargeted: boolean, headReset: boolean): PreparedCheckoutReset {
  return headReset ? (retargeted ? 'retargeted' : 'base_moved') : 'none'
}

async function attemptPreparedWorktreeCreate(
  args: ConsumePreparedWorktreeArgs
): Promise<PreparedWorktreeCreateAttempt> {
  const options = args.options ?? {}
  const claim = await claimPreparedWorktree(args, options)
  if (claim.status === 'miss') {
    return claim
  }
  const { entry, reservation } = claim
  try {
    // Finalize resets to the requested commit before handing over a retargeted preparation.
    const { preparedHeadReset, ...result } = await timePhase(
      args,
      'prepared_checkout_finalize',
      async () => {
        const parentDir = isWindowsAbsolutePathLike(args.worktreePath)
          ? win32.dirname(args.worktreePath)
          : posix.dirname(args.worktreePath)
        await mkdir(toHostFilesystemPath(parentDir), { recursive: true })
        return finalizePreparedWorktree({
          repoPath: args.repoPath,
          preparedPath: entry.preparedPath,
          worktreePath: args.worktreePath,
          branch: args.branch,
          baseBranch: args.baseBranch,
          refreshLocalBaseRef: args.refreshLocalBaseRef,
          options,
          expectedLockReason: entry.lockReason,
          operation: entry.operation,
          knownLockPath: entry.lockPath
        })
      }
    )
    releasePreparationObligation(entry)
    const rearm = deferRearmPreparation(entry, reservation, args.baseBranch, claim.canonicalBase)
    return {
      status: 'hit',
      retargeted: claim.retargeted,
      reset: preparedCheckoutReset(claim.retargeted, preparedHeadReset),
      origin: entry.activity.origin(),
      ...entry.activity.timesAt(claim.claimedAt),
      result,
      rearm
    }
  } catch (error) {
    trackPreparationDiscard(worktreePreparationGit.run(() => discardPreparationEntry(entry)))
    if (options.signal?.aborted) {
      releaseClaimAfterCreate(reservation)()
      options.signal.throwIfAborted()
    }
    if (error instanceof PreparedWorktreeFinalizationPendingError) {
      releaseClaimAfterCreate(reservation)()
      throw error.originalError
    }
    const rearm = releaseClaimAfterCreate(reservation)
    if (error instanceof PreparedCheckoutBranchConfigError) {
      return { status: 'miss', reason: 'branch_config', rearm }
    }
    console.warn(
      '[worktree-create] prepared checkout could not be finalized; using normal add',
      error
    )
    return { status: 'miss', reason: 'finalize_failed', rearm }
  }
}

export async function _resetWorktreeCreatePreparationsForTests(): Promise<void> {
  resetPreparationConsumeHistoryForTests()
  await _resetPreparationPoolForTests()
}
