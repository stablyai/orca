import { assertExplicitParentBeforeCheckout } from '../../../runtime/workspaces/lineage/runtime-project-lineage'
import { appendLineageDiagnosticComment } from '../../../runtime/workspaces/lineage/runtime-worktree-lineage-recording'
import { resolveTaskFolderForCheckout } from '../../../runtime/workspaces/task-folder/task-folder-initial-commits'
import { worktreeCreateGit } from '../../../git/worktrees/creation/worktree-create-git-executor'
import type { BroadcastableWindow } from '../../../host/full-window-broadcast-port'
import { existsSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import type { CreateWorktreeResult } from '#shared/worktree/create-types'
import type { PreparationRearmHolder } from '../preparation/worktree-create-preparation'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { getEffectiveHooksAsync } from '../../../workspace-hooks/hooks'
import { shouldRunSetupForCreate } from '../../../workspace-hooks/effective-hook-config'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'
import { extendOrcaWorktreeSettle } from '../../catalog/orca-worktree-mutation-echo'
import { computeWorkspaceRootAsync } from '../../paths/worktree-logic'
import { notifyLineageRepos } from '../../catalog/worktree-lineage-change-notification'
import { composeWorktreeId } from '#shared/worktree/id'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  createWorktreeCreateTimingRecorder,
  type WorktreeCreateTimingRecorder
} from '../worktree-create-timing'
import { isWorktreePathReserved } from '../reserved-worktree-path'
import { materializeWorktreeContentPaths } from '../worktree-content-paths'
import { addLocalWorktreeCheckout } from '../worktree-create-checkout'
import { materializeTaskFolderAroundAnchor } from '../worktree-create-task-folder'
import {
  openWorktreeCreatePathClaim,
  type WorktreeCreatePathClaim
} from '../worktree-create-in-flight'
import {
  openLocalWorktreeCreate,
  localCreatePath,
  emitLocalCreateProgress,
  type LocalWorktreeCreateRequest
} from './local-create-context'
import { chooseLocalCreateBase, startLocalCreateBase } from './local-create-base'
import { settleLocalCreateBaseAndName } from './local-create-settlement'
import { resolveReusedBranch } from './local-create-reused-branch'
import {
  assertNoPendingRemovalOfLocalCreate,
  resolveLocalCreateName,
  shouldRetireLocalCreateName
} from './local-create-name'
import {
  authorizeLocalCreateRoots,
  persistLocalCreate,
  resolveLocalCreateSparseCheckout
} from './local-create-metadata'
import { prepareLocalCreateSetup } from './local-create-setup'
import { startLocalCreateTerminals } from './local-create-terminals'
import { buildLocalCreateResult } from './local-create-result'
import {
  desktopParentOrigin,
  assertAttachableParentWorkspace,
  assertCreatableCrossStoreParent,
  recordWorkspaceLineageForCreatedWorktree
} from './local-create-lineage'

type LocalCreateRun = {
  pathClaim: WorktreeCreatePathClaim
  rearm: PreparationRearmHolder
  onWorkspaceCreated: ((worktreeId: string) => void) | undefined
}

// Desktop IPC flow only; the runtime has its own in runtime/workspaces/creation/runtime-local-worktree-create.ts.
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
  const { repo, store, runtime, timing } = request
  let { args } = request
  const restricted = store.getSettings().workspaceLineagePolicy === 'same-project'
  const resolveParent = () =>
    runtime.parts.projects.resolveLineageForWorktreeCreate(
      {
        parentWorkspace: args.parentWorkspace,
        ...desktopParentOrigin(args),
        crossStoreParent: args.crossStoreParent,
        comment: args.comment
      },
      repo
    )
  const policyLineage = restricted ? await resolveParent() : undefined
  if (policyLineage) {
    args = { ...args, comment: appendLineageDiagnosticComment(args.comment, policyLineage) }
  }
  request = { ...request, args }
  // Why: no await without a ref, so the common create keeps its synchronous probe start.
  if (args.crossStoreParent !== undefined) {
    await assertCreatableCrossStoreParent(runtime, args.crossStoreParent)
  }
  // A task id in the note names the parent here, as it does for every other create path.
  const resolveNoteLineage = async () =>
    args.comment && !args.parentWorkspace && !args.crossStoreParent
      ? await runtime.parts.projects
          .resolveLineageForWorktreeCreate({ comment: args.comment }, repo)
          .catch(() => undefined)
      : undefined
  let noteLineage = policyLineage ?? (args.comment ? await resolveNoteLineage() : undefined)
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
  const { base, name, staleBase } = await settleLocalCreateBaseAndName(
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
  // The policy may have been enabled while we fetched the base.
  if (
    !restricted &&
    (args.parentWorkspace || args.crossStoreParent) &&
    store.getSettings().workspaceLineagePolicy === 'same-project'
  ) {
    noteLineage = await resolveParent()
  }
  assertExplicitParentBeforeCheckout(store, repo, noteLineage)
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
  const worktree = await persistLocalCreate(create, {
    worktreeId,
    createdAt,
    checkout: created,
    name,
    base,
    pushTarget: checkout.configuredPushTarget,
    sparse,
    taskFolder,
    anchorCheckout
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
  runtime.parts.catalog.invalidateWorktreeCatalog(repo.id)
  const stagedStartup = await startLocalCreateTerminals(create, worktree, preparedSetup)

  extendOrcaWorktreeSettle(repo.id)
  notifyLineageRepos(
    (repoId) => {
      notifyWorktreesChanged(request.mainWindow, repoId)
      // Paired clients otherwise hear of the new checkout only once its held watcher echoes flush.
      runtime.parts.events.notifyWorktreesChangedForRemoteClients(repoId)
    },
    repo.id,
    lineage.lineage?.parentWorktreeId
  )
  return buildLocalCreateResult(create, {
    worktree,
    lineage,
    addResult: checkout.addResult,
    baseFallback: base.baseFallback,
    staleBase,
    taskFolder,
    includeCopyWarning,
    preparedSetup,
    stagedStartup
  })
}
