/* eslint-disable max-lines */

import { fetchDespiteSubmoduleFailure } from '../../../shared/git/fetch/git-fetch-submodule-failure'
import { resolveTaskFolderForCheckout } from '../../runtime/workspaces/task-folder/task-folder-initial-commits'
import { worktreeCreateGit } from '../../git/worktrees/creation/worktree-create-git-executor'
import type { BroadcastableWindow } from '../../host/full-window-broadcast-port'
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  CreateWorktreeArgs,
  CreateWorktreeResult
} from '../../../shared/worktree/create-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import type { WorkspaceLineage } from '../../../shared/worktree/lineage-types'
import type { GitPushTarget, Worktree } from '../../../shared/worktree/types'
import { isGitHubHostAuthenticated } from '../../github/repositories/github-enterprise-repository'
import type { PreparationRearmHolder } from '../../workspaces/creation/preparation/worktree-create-preparation'
import { validateGitPushTarget } from '../../git/remotes/push-target-validation'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getEffectiveHooksAsync } from '../../workspace-hooks/hooks'
import { shouldRunSetupForCreate } from '../../workspace-hooks/effective-hook-config'
import { notifyWorktreesChanged } from './worktree-change-notifications'
import { extendOrcaWorktreeSettle } from '../../workspaces/catalog/orca-worktree-mutation-echo'
import { computeWorkspaceRootAsync } from '../../workspaces/paths/worktree-logic'
import { notifyLineageRepos } from '../../workspaces/catalog/worktree-lineage-change-notification'
import { composeWorktreeId, getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { sharesWorktreeLineageBoundary } from '../../../shared/worktree/lineage/resolved-worktree-lineage'
import { CrossStoreParentRefSchema } from '../../../shared/rpc-contract/workspaces/cross-store-parent-params'
import { assertParentInAnotherStore } from '../../runtime/workspaces/lineage/cross-store-parent-store-check'
import {
  crossStoreManualLineage,
  recordCreatedWorktreeLineage
} from '../../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import type { WorktreeLineageResolution } from '../../runtime/workspaces/lineage/runtime-worktree-lineage-resolution'
import {
  cleanupUnusedWorktreePushTargetRemoteWithExec,
  sameGitHubRemoteUrl,
  type GitRemoteExec,
  type WorktreePushTargetStore
} from '../../git/remotes/worktree-push-target-cleanup'
import {
  cleanupRemoteExec,
  reconcileOrphanedPrRemotes
} from '../../git/remotes/worktree-push-target-reconciliation'
import {
  prepareWorktreePushTargetWithExec,
  remoteAlreadyMatchesUrl,
  restoreUpstreamAfterMaterialize,
  trackReusedForkBranch
} from '../../git/remotes/worktree-push-target-setup'
import {
  buildNarrowForkFetchRefspec,
  forkRemoteTrackingRefExists
} from '../../git/refs/fork-remotes/fork-remote-refspec'
import { migrateForkRemoteRefspecs } from '../../git/remotes/worktree-push-target-refspec-migration'
import {
  createWorktreeCreateTimingRecorder,
  type WorktreeCreateTimingRecorder
} from '../../workspaces/creation/worktree-create-timing'
import { isWorktreePathReserved } from '../../workspaces/creation/reserved-worktree-path'
import { materializeWorktreeContentPaths } from '../../workspaces/creation/worktree-content-paths'
import { addLocalWorktreeCheckout } from '../../workspaces/creation/worktree-create-checkout'
import { materializeTaskFolderAroundAnchor } from '../../workspaces/creation/worktree-create-task-folder'
import {
  openWorktreeCreatePathClaim,
  type WorktreeCreatePathClaim
} from '../../workspaces/creation/worktree-create-in-flight'
import { isWslMoveWorktreeBlocked } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-background-backoff'
import {
  hostWorktreeTarget,
  type HostWorktreeTarget
} from '../../../shared/worktree/host-qualified-identity'
import {
  readAllWorktreeMetaForHost,
  readWorktreeMetaForHost,
  worktreeRowTarget
} from '../../persistence/host-qualified-worktree-meta'
import {
  openLocalWorktreeCreate,
  localCreatePath,
  emitLocalCreateProgress,
  type LocalWorktreeCreateRequest
} from './create/local/local-create-context'
import { chooseLocalCreateBase, startLocalCreateBase } from './create/local/local-create-base'
import { settleLocalCreateBaseAndName } from './create/local/local-create-settlement'
import { resolveReusedBranch } from './create/local/local-create-reused-branch'
import {
  assertNoPendingRemovalOfLocalCreate,
  resolveLocalCreateName,
  shouldRetireLocalCreateName
} from './create/local/local-create-name'
import {
  authorizeLocalCreateRoots,
  persistLocalCreate,
  resolveLocalCreateSparseCheckout
} from './create/local/local-create-metadata'
import { prepareLocalCreateSetup } from './create/local/local-create-setup'
import { startLocalCreateTerminals } from './create/local/local-create-terminals'
import { buildLocalCreateResult } from './create/local/local-create-result'

// Removal imports both from here; the notifier lives apart so light callers skip this module.
export { notifyWorktreesChanged }

// Bound network fetches so Windows credential-manager GUI hangs cannot wedge a push target (STA-1292).
const DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS = 60_000
// Coalesce spawn/sync materialization so competing remote adds cannot strand duplicates.
const worktreePushTargetMaterializeInflight = new Map<string, Promise<GitPushTarget>>()

function worktreePushTargetMaterializeKey(repoPath: string, remoteName: string): string {
  return `${repoPath}::${remoteName}`
}

/** Missing parent picks degrade to no nesting; malformed or self-referential keys still fail. */
export function assertAttachableParentWorkspace(
  store: Store,
  parentWorkspace: CreateWorktreeArgs['parentWorkspace'],
  childWorkspaceKey: ReturnType<typeof worktreeWorkspaceKey>
): void {
  if (!parentWorkspace) {
    return
  }
  if (parentWorkspace === childWorkspaceKey) {
    throw new Error('A worktree cannot be attached to itself.')
  }
  const parentScope = parseWorkspaceKey(parentWorkspace)
  if (!parentScope) {
    throw new Error(`Invalid parent workspace: ${parentWorkspace}`)
  }
  if (parentScope.type === 'folder' && !store.getFolderWorkspace(parentScope.folderWorkspaceId)) {
    console.warn(`[worktree-create] parent folder workspace not found: ${parentWorkspace}`)
    return
  }
  if (parentScope.type === 'worktree' && !store.getWorktreeMeta(parentScope.worktreeId)) {
    console.warn(`[worktree-create] parent worktree workspace not found: ${parentWorkspace}`)
  }
}

type CreatedWorktreeLineageRecords = {
  lineage: CreateWorktreeResult['lineage']
  workspaceLineage: CreateWorktreeResult['workspaceLineage']
  crossStoreLineage?: CreateWorktreeResult['crossStoreLineage']
}

const NO_CREATED_WORKTREE_LINEAGE: CreatedWorktreeLineageRecords = {
  lineage: null,
  workspaceLineage: null
}

/** `noteLineage`: the common create resolver's answer for a task id in the note, absent an explicit parent. */
export function recordWorkspaceLineageForCreatedWorktree(
  store: Store,
  args: CreateWorktreeArgs,
  worktree: Worktree,
  createdAt: number,
  noteLineage?: WorktreeLineageResolution
): CreatedWorktreeLineageRecords {
  if (args.crossStoreParent) {
    const { crossStoreLineage, warnings } = recordCreatedWorktreeLineage(
      store,
      worktree,
      crossStoreManualLineage(args.crossStoreParent)
    )
    for (const warning of warnings) {
      console.warn(`[worktree-create] ${warning.message}`)
    }
    return { ...NO_CREATED_WORKTREE_LINEAGE, crossStoreLineage: crossStoreLineage ?? null }
  }
  if (!args.parentWorkspace && noteLineage) {
    const { lineage, workspaceLineage, warnings } = recordCreatedWorktreeLineage(
      store,
      worktree,
      noteLineage
    )
    for (const warning of warnings) {
      console.warn(`[worktree-create] ${warning.message}`)
    }
    return { lineage, workspaceLineage }
  }
  if (!args.parentWorkspace || !worktree.instanceId) {
    return NO_CREATED_WORKTREE_LINEAGE
  }
  const childWorkspaceKey = worktreeWorkspaceKey(worktree.id)
  if (args.parentWorkspace === childWorkspaceKey) {
    console.warn(`[worktree-create] refusing to attach ${worktree.id} to itself`)
    return NO_CREATED_WORKTREE_LINEAGE
  }
  const parentScope = parseWorkspaceKey(args.parentWorkspace)
  if (!parentScope) {
    console.warn(`[worktree-create] ignoring invalid parent workspace ${args.parentWorkspace}`)
    return NO_CREATED_WORKTREE_LINEAGE
  }
  if (parentScope.type === 'folder' && !store.getFolderWorkspace(parentScope.folderWorkspaceId)) {
    console.warn(`[worktree-create] parent folder workspace disappeared: ${args.parentWorkspace}`)
    return NO_CREATED_WORKTREE_LINEAGE
  }
  const parentWorktreeMeta =
    parentScope.type === 'worktree'
      ? ((worktree.hostId
          ? readWorktreeMetaForHost(store, parentScope.worktreeId, worktree.hostId)
          : undefined) ?? store.getWorktreeMeta(parentScope.worktreeId))
      : null
  if (parentScope.type === 'worktree' && !parentWorktreeMeta) {
    console.warn(`[worktree-create] parent worktree workspace disappeared: ${args.parentWorkspace}`)
    return NO_CREATED_WORKTREE_LINEAGE
  }

  // Folder parents have no WorktreeLineage row; their link is the workspace lineage record.
  let lineage: CreateWorktreeResult['lineage'] = null
  let parentOutsideLineageBoundary = false
  let lineageOwnedByTwin = false
  if (parentScope.type === 'worktree' && parentWorktreeMeta) {
    if (!parentWorktreeMeta.instanceId) {
      console.warn(
        `[worktree-create] parent ${parentScope.worktreeId} has no instance identity; skipping lineage`
      )
    } else if (!sharesWorktreeLineageBoundary(worktree, parentWorktreeMeta)) {
      parentOutsideLineageBoundary = true
      console.warn(
        `[worktree-create] parent ${parentScope.worktreeId} is outside ${worktree.id}'s execution host; skipping lineage`
      )
    } else {
      const target = worktreeRowTarget(store, worktree)
      lineage =
        (target &&
          store.setWorktreeLineage(target, {
            worktreeId: worktree.id,
            worktreeInstanceId: worktree.instanceId,
            parentWorktreeId: parentScope.worktreeId,
            parentWorktreeInstanceId: parentWorktreeMeta.instanceId,
            origin: 'manual',
            capture: { source: 'manual-action', confidence: 'explicit' },
            createdAt
          })) ??
        null
      lineageOwnedByTwin = lineage === null
    }
  }

  // Out-of-boundary parents and twin-owned buckets must not persist cross-host workspace links.
  if (parentOutsideLineageBoundary || lineageOwnedByTwin) {
    return NO_CREATED_WORKTREE_LINEAGE
  }

  const row: WorkspaceLineage = {
    childWorkspaceKey,
    childInstanceId: worktree.instanceId,
    parentWorkspaceKey: args.parentWorkspace,
    parentInstanceId:
      parentScope.type === 'folder'
        ? parentScope.folderWorkspaceId
        : (parentWorktreeMeta?.instanceId ?? null),
    origin: 'manual',
    capture: {
      source: parentScope.type === 'worktree' ? 'manual-action' : 'active-workspace',
      confidence: 'explicit'
    },
    createdAt
  }
  if (parentScope.type === 'folder') {
    // The checkout exists by now, so a same-id twin owning the bucket only warns.
    const target = worktreeRowTarget(store, worktree)
    const workspaceLineage = (target && store.setFolderParentLineage(target, row)) ?? null
    if (!workspaceLineage) {
      console.warn(
        `[worktree-create] ${worktree.id}'s lineage is held by a same-path workspace on another host; skipping lineage`
      )
    }
    return { lineage, workspaceLineage }
  }
  // A recorded worktree link already wrote this row as its workspace projection.
  const workspaceLineage = lineage ? row : store.setWorkspaceLineage(row)
  return { lineage, workspaceLineage }
}

/** Same refusal as the RPC create, before any checkout exists: a well-formed ref from another store. */
async function assertCreatableCrossStoreParent(
  runtime: OrcaRuntimeService,
  parent: NonNullable<CreateWorktreeArgs['crossStoreParent']>
): Promise<void> {
  // IPC args are unchecked.
  if (!CrossStoreParentRefSchema.safeParse(parent).success) {
    throw new Error('The parent on another machine is malformed.')
  }
  await assertParentInAnotherStore(parent, () => runtime.readStoreInstallationId())
}

export async function prepareWorktreePushTarget(
  repoPath: string,
  target: GitPushTarget,
  store?: WorktreePushTargetStore | null,
  repoId?: string,
  gitOptions: { wslDistro?: string } = {},
  // Ownership evidence comes only from the host this git runs on.
  hostId?: ExecutionHostId
): Promise<GitPushTarget> {
  await validateGitPushTarget(repoPath, target, gitOptions)
  const prepared = await prepareWorktreePushTargetWithExec(
    // Bound only network fetch; local remote/config probes retain normal untimed behavior.
    (args, cwd) =>
      gitExecFileAsync(args, {
        cwd,
        ...gitOptions,
        ...(args[0] === 'fetch' ? { timeout: DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS } : {})
      }),
    repoPath,
    target,
    (existingRemote) =>
      store
        ? isPushTargetRemoteCreatedByKnownWorktree(
            store,
            { ...target, remoteName: existingRemote },
            repoId,
            hostId
          )
        : false,
    (host) => isGitHubHostAuthenticated(host, repoPath, null, gitOptions)
  )
  // Narrow legacy fork remotes opportunistically without adding migration latency to creation.
  if (store && repoId) {
    void migrateForkRemoteRefspecs(repoPath, repoId, store, gitOptions)
  }
  return prepared
}

/** Carry the proven Git execution host; worktree ID alone cannot distinguish host twins. */
export function ipcGitWorktreeTarget(args: {
  worktreeId?: string
  connectionId?: string
}): HostWorktreeTarget | undefined {
  return args.worktreeId
    ? hostWorktreeTarget({
        id: args.worktreeId,
        hostId: getConnectionExecutionHostId(args.connectionId)
      })
    : undefined
}

export async function materializeWorktreePushTargetRemote(
  repoPath: string,
  target: GitPushTarget,
  store?: WorktreePushTargetStore | null,
  repoId?: string,
  gitOptions: { wslDistro?: string } = {},
  worktree?: HostWorktreeTarget
): Promise<GitPushTarget> {
  if (!target.remoteUrl || target.remoteCreated) {
    return target
  }
  const execGit: GitRemoteExec = (args, cwd) => gitExecFileAsync(args, { cwd, ...gitOptions })
  if (await remoteAlreadyMatchesUrl(execGit, repoPath, target.remoteName, target.remoteUrl)) {
    return runForkRemoteAdoption(repoPath, target, () =>
      adoptExistingForkRemoteForBranch(
        execGit,
        repoPath,
        target,
        gitOptions,
        store,
        repoId,
        worktree
      )
    )
  }
  const key = worktreePushTargetMaterializeKey(repoPath, target.remoteName)
  const existing = worktreePushTargetMaterializeInflight.get(key)
  if (existing) {
    // Join the remote mint, then adopt this caller's branch; failed mints roll back, so propagate rather than writing ghost config.
    await existing
    return runForkRemoteAdoption(repoPath, target, () =>
      adoptExistingForkRemoteForBranch(
        execGit,
        repoPath,
        target,
        gitOptions,
        store,
        repoId,
        worktree
      )
    )
  }
  const promise = prepareWorktreePushTarget(
    repoPath,
    target,
    store,
    repoId,
    gitOptions,
    worktree?.hostId
  )
    .then((prepared) => restoreUpstreamAfterMaterialize(execGit, repoPath, prepared))
    .then((prepared) => {
      persistMaterializedPushTargetIfChanged(store, worktree, prepared, target.remoteName)
      return prepared
    })
    .finally(() => {
      if (worktreePushTargetMaterializeInflight.get(key) === promise) {
        worktreePushTargetMaterializeInflight.delete(key)
      }
    })
  worktreePushTargetMaterializeInflight.set(key, promise)
  return promise
}

// Remote reuse still needs this branch's refspec, tracking ref and upstream, including after the initial materialization.
async function adoptExistingForkRemoteForBranch(
  execGit: GitRemoteExec,
  repoPath: string,
  target: GitPushTarget,
  gitOptions: { wslDistro?: string },
  store: WorktreePushTargetStore | null | undefined,
  repoId: string | undefined,
  worktree: HostWorktreeTarget | undefined
): Promise<GitPushTarget> {
  await trackReusedForkBranch(execGit, repoPath, target.remoteName, target.branchName)
  // Config widening imports no refs; fetch missing tracking refs before upstream assignment while repeat calls stay local.
  if (
    !(await forkRemoteTrackingRefExists(execGit, repoPath, target.remoteName, target.branchName))
  ) {
    // Bound this network fetch like the full-mint path.
    await fetchDespiteSubmoduleFailure(
      [
        'fetch',
        '--no-tags',
        target.remoteName,
        buildNarrowForkFetchRefspec(target.remoteName, target.branchName)
      ],
      (args) =>
        gitExecFileAsync(args, {
          cwd: repoPath,
          ...gitOptions,
          timeout: DEFERRED_PUSH_TARGET_FETCH_TIMEOUT_MS
        })
    )
  }
  const restored = await restoreUpstreamAfterMaterialize(execGit, repoPath, target)
  // Persist inherited Orca ownership for orphan cleanup; derive repo ID because IPC and runtime callers supply different context.
  const ownerRepoId = repoId ?? (worktree ? getRepoIdFromWorktreeId(worktree.id) : undefined)
  const owned =
    store !== undefined &&
    ownerRepoId !== undefined &&
    // SAFETY: Legacy null keeps this branch's original failure rather than introducing a fallback.
    isPushTargetRemoteCreatedByKnownWorktree(store!, restored, ownerRepoId, worktree?.hostId)
  const adopted = owned ? { ...restored, remoteCreated: true } : restored
  persistMaterializedPushTargetIfChanged(store, worktree, adopted, target.remoteName)
  return adopted
}

// Serialize per-remote adoption: concurrent git config writes can fail locks or duplicate refspecs.
const forkRemoteAdoptionQueue = new Map<string, Promise<unknown>>()

function runForkRemoteAdoption<T>(
  repoPath: string,
  target: GitPushTarget,
  run: () => Promise<T>
): Promise<T> {
  const key = worktreePushTargetMaterializeKey(repoPath, target.remoteName)
  const previous = forkRemoteAdoptionQueue.get(key)
  const next = previous ? previous.then(run, run) : run()
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  forkRemoteAdoptionQueue.set(key, settled)
  void settled.finally(() => {
    if (forkRemoteAdoptionQueue.get(key) === settled) {
      forkRemoteAdoptionQueue.delete(key)
    }
  })
  return next
}

// Deferred creation bypasses create-time metadata writes; persist ownership or reused remote names for cleanup and status.
function persistMaterializedPushTargetIfChanged(
  store: WorktreePushTargetStore | null | undefined,
  worktree: HostWorktreeTarget | undefined,
  target: GitPushTarget,
  originalRemoteName?: string
): void {
  const remoteRenamed = originalRemoteName !== undefined && target.remoteName !== originalRemoteName
  if ((!target.remoteCreated && !remoteRenamed) || !worktree || !store?.setWorktreeMeta) {
    return
  }
  const repoId = getRepoIdFromWorktreeId(worktree.id)
  const repos = store.getRepos?.()
  // A copy whose repo this host no longer has gets no new row.
  if (
    repos &&
    !repos.some((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === worktree.hostId)
  ) {
    return
  }
  // Bookkeeping incidental to the push: a project a WSL move is taking skips it, not the push.
  if (isWslMoveWorktreeBlocked(worktree.id, worktree.hostId)) {
    return
  }
  store.setWorktreeMeta(worktree, { pushTarget: target })
}

function isPushTargetRemoteCreatedByKnownWorktree(
  store: WorktreePushTargetStore,
  target: GitPushTarget,
  repoId?: string,
  // A same-id twin's remote on another host proves nothing about this host's remote.
  hostId?: ExecutionHostId
): boolean {
  const rows = hostId ? readAllWorktreeMetaForHost(store, hostId) : store.getAllWorktreeMeta()
  return Object.entries(rows).some(([worktreeId, meta]) => {
    if (repoId && getRepoIdFromWorktreeId(worktreeId) !== repoId) {
      return false
    }
    const created = meta.pushTarget
    // A URL match alone could claim a remote the user added for the same fork.
    return Boolean(
      created?.remoteCreated &&
      created.remoteName === target.remoteName &&
      created.remoteUrl &&
      target.remoteUrl &&
      sameGitHubRemoteUrl(created.remoteUrl, target.remoteUrl)
    )
  })
}

export async function cleanupUnusedWorktreePushTargetRemote(
  repoPath: string,
  removedWorktreeId: string,
  removed: Pick<WorktreeMeta, 'instanceId' | 'pushTarget'> | undefined,
  store: WorktreePushTargetStore,
  gitOptions: { wslDistro?: string } = {},
  preservedBranchHostId?: ExecutionHostId
): Promise<void> {
  try {
    await cleanupUnusedWorktreePushTargetRemoteWithExec(
      repoPath,
      removedWorktreeId,
      removed,
      store,
      cleanupRemoteExec(gitOptions),
      preservedBranchHostId
    )
  } catch (error) {
    console.warn(`[worktrees] Failed to clean up fork PR remote for ${removedWorktreeId}`, error)
  }
  // Reclaim legacy/external-removal leaks asynchronously; per-repo rate limits bound subprocess cost.
  void reconcileOrphanedPrRemotes(
    repoPath,
    getRepoIdFromWorktreeId(removedWorktreeId),
    store,
    gitOptions,
    preservedBranchHostId
  )
}

type LocalCreateRun = {
  pathClaim: WorktreeCreatePathClaim
  rearm: PreparationRearmHolder
  onWorkspaceCreated: ((worktreeId: string) => void) | undefined
}

export function createLocalWorktree(
  args: LocalWorktreeCreateRequest['args'],
  repo: Repo,
  store: Store,
  mainWindow: BroadcastableWindow | null,
  runtime: OrcaRuntimeService,
  timing: WorktreeCreateTimingRecorder = createWorktreeCreateTimingRecorder(),
  onWorkspaceCreated?: (worktreeId: string) => void
): Promise<CreateWorktreeResult> {
  // Always rearm consumed preparation, even if later copy, metadata or startup work fails.
  const rearm: PreparationRearmHolder = { fire: () => {} }
  const pathClaim = openWorktreeCreatePathClaim()
  return worktreeCreateGit
    .run(() =>
      performLocalWorktreeCreate(
        { args, repo, store, mainWindow, runtime, timing },
        { pathClaim, rearm, onWorkspaceCreated }
      )
    )
    .finally(() => {
      pathClaim.release()
      // Finish create timing before rearm so replacement preparation is not charged to this request.
      timing.finish()
      rearm.fire()
    })
}

async function performLocalWorktreeCreate(
  request: LocalWorktreeCreateRequest,
  { pathClaim, rearm, onWorkspaceCreated }: LocalCreateRun
): Promise<CreateWorktreeResult> {
  const { args, repo, store, runtime, timing } = request
  // Why: no await without a ref, so the common create keeps its synchronous probe start.
  if (args.crossStoreParent !== undefined) {
    await assertCreatableCrossStoreParent(runtime, args.crossStoreParent)
  }
  // A task id in the note names the parent here, as it does for every other create path.
  const noteLineage =
    args.comment && !args.parentWorkspace && !args.crossStoreParent
      ? await runtime
          .resolveLineageForWorktreeCreate({ comment: args.comment }, repo)
          .catch(() => undefined)
      : undefined
  const create = openLocalWorktreeCreate(request)

  const { username, branchSettings, chosenBase, taskFolderWorkspaceRoot } =
    await chooseLocalCreateBase(create)
  const startedBase = await startLocalCreateBase(create, chosenBase)
  const workspaceRoot =
    taskFolderWorkspaceRoot ?? (await computeWorkspaceRootAsync(repo.path, create.pathSettings))

  // Hook validation is ref-independent and can overlap required tracking-base refresh.
  if ((await getEffectiveHooksAsync(repo))?.scripts.setup) {
    shouldRunSetupForCreate(repo, args.setupDecision)
  }
  const sparse = resolveLocalCreateSparseCheckout(create)

  await assertNoPendingRemovalOfLocalCreate(create, username, branchSettings, workspaceRoot)
  const naming = {
    username,
    branchSettings,
    claimPath: (sanitizedName: string): string | null => {
      const candidatePath = localCreatePath(create, workspaceRoot, sanitizedName)
      // Pending removals and archived workspaces still own paths Git may already have deleted.
      return !existsSync(candidatePath) &&
        !isWorktreePathReserved(store, repo, candidatePath) &&
        pathClaim.claim(candidatePath)
        ? candidatePath
        : null
    }
  }
  const reusedBranch = await resolveReusedBranch(create, startedBase.base, username)
  const startedName = await resolveLocalCreateName(create, {
    ...naming,
    base: startedBase.base,
    reusedBranch
  })
  const { base, name, staleBaseWarning } = await settleLocalCreateBaseAndName(
    create,
    startedBase,
    startedName,
    (settledBase) => {
      pathClaim.release()
      return resolveLocalCreateName(create, { ...naming, base: settledBase, reusedBranch: null })
    }
  )

  assertAttachableParentWorkspace(
    store,
    args.parentWorkspace,
    worktreeWorkspaceKey(composeWorktreeId(repo.id, name.worktreePath))
  )
  const { legacyFetch } = startedBase
  if (legacyFetch) {
    await timing.time('refresh_base_ref', async () => {
      await legacyFetch
    })
  }

  const taskFolderPlan = await resolveTaskFolderForCheckout(store, repo, args)
  const worktreePath = taskFolderPlan
    ? joinPath(name.worktreePath, taskFolderPlan.anchor.segment)
    : name.worktreePath
  // Why: the catalog watcher can publish the checkout mid-create; the renderer must not seed it a shell yet.
  emitLocalCreateProgress(create, 'creating', {
    worktreeId: composeWorktreeId(repo.id, worktreePath)
  })
  const checkout = await addLocalWorktreeCheckout({
    repo,
    store,
    settings: create.settings,
    workspaceRoot,
    worktreePath,
    branchName: name.branchName,
    branchIntent: args.branchIntent,
    checkoutExistingBranch: name.checkoutExistingBranch,
    baseBranch: base.baseBranch,
    remoteTrackingBase: base.remoteTrackingBase,
    verifiedBase: base.verifiedBase,
    sparseDirectories: sparse.directories,
    pushTarget: args.pushTarget,
    generatedNameToRetire: shouldRetireLocalCreateName(create) ? name.sanitizedName : undefined,
    gitOptions: create.gitOptions,
    onCheckoutProgress: args.creationId
      ? (progress) => emitLocalCreateProgress(create, 'creating', { checkout: progress })
      : undefined,
    allowPreparedCheckout: !taskFolderPlan,
    pathExists: async (path) => existsSync(path),
    rearm,
    timing
  })
  const { created } = checkout
  const worktreeId = composeWorktreeId(repo.id, created.path)
  if (created.path !== worktreePath) {
    emitLocalCreateProgress(create, 'creating', { worktreeId })
  }

  const anchorCheckout = {
    repoPath: repo.path,
    checkoutPath: created.path,
    checkoutExistingBranch: name.checkoutExistingBranch,
    gitOptions: create.gitOptions
  }
  const taskFolder = taskFolderPlan
    ? await materializeTaskFolderAroundAnchor(anchorCheckout, {
        plan: taskFolderPlan,
        taskRootPath: name.worktreePath,
        branchName: name.branchName,
        refreshRemoteBase: create.settings.refreshLocalBaseRefOnWorktreeCreate,
        memberBaseBranches: args.memberBaseBranches
      })
    : null

  const createdAt = Date.now()
  const isNested = Boolean(
    args.parentWorkspace || args.crossStoreParent || (noteLineage && noteLineage.kind !== 'none')
  )
  const { worktree, companionManualOrderUpdates } = await persistLocalCreate(create, {
    worktreeId,
    createdAt,
    checkout: created,
    name,
    base,
    pushTarget: checkout.configuredPushTarget,
    sparse,
    taskFolder,
    anchorCheckout,
    isNested,
    gitWorktrees: checkout.listingComplete ? checkout.worktrees : undefined
  })
  onWorkspaceCreated?.(worktreeId)
  const lineage = recordWorkspaceLineageForCreatedWorktree(
    store,
    args,
    worktree,
    createdAt,
    noteLineage
  )
  authorizeLocalCreateRoots(create, checkout, taskFolder)

  // Shared paths and private copies must exist before setup scripts need them.
  const { includeCopyWarning } = await materializeWorktreeContentPaths(
    repo,
    created.path,
    create.gitOptions,
    timing
  )
  const preparedSetup = await prepareLocalCreateSetup(create, {
    worktreePath,
    createdPath: created.path,
    taskFolder
  })

  // Startup resolves the new id before lifecycle notifications invalidate runtime caches.
  runtime.invalidateWorktreeCatalog(repo.id)
  const stagedStartup = await startLocalCreateTerminals(create, worktree, preparedSetup)

  extendOrcaWorktreeSettle(repo.id)
  notifyLineageRepos(
    (repoId) => {
      notifyWorktreesChanged(request.mainWindow, repoId)
      // Paired clients otherwise hear of the new checkout only once its held watcher echoes flush.
      runtime.notifyWorktreesChangedForRemoteClients(repoId)
    },
    repo.id,
    lineage.lineage?.parentWorktreeId
  )
  return buildLocalCreateResult(create, {
    worktree,
    lineage,
    addResult: checkout.addResult,
    baseFallback: base.baseFallback,
    staleBaseWarning,
    taskFolder,
    includeCopyWarning,
    preparedSetup,
    stagedStartup,
    companionManualOrderUpdates
  })
}
