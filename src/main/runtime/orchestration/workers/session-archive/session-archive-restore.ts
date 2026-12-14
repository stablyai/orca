import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import { composeWorktreeId } from '../../../../../shared/worktree/id'
import type { RuntimeRepoSelector } from '../../../workspaces/catalog/runtime-repo-selector'
import {
  applySnapshot,
  deleteRestoreBranch,
  findRestoredWorktree,
  prepareRestoreBranch
} from './session-archive-git'
import {
  SESSION_ARCHIVE_BUNDLE_FILE,
  type ConversationArchiveManifest,
  type SessionArchiveManifest
} from './session-archive-manifest'
import { dispatchArchiveDir, openSessionArchiveRoot, readLatestTurn } from './session-archive-store'
import { restoreTranscript, type AgentHistoryRoots } from './session-archive-transcript'

export type SessionArchiveRestoreRuntime = Pick<
  OrcaRuntimeService,
  'createManagedWorktree' | 'showRepo'
>

export type RestoredWorktree = {
  worktreeId: string
  cwd: string
  branch: string
  manifest: SessionArchiveManifest
}

export type RestoredSession = RestoredWorktree & {
  manifest: ConversationArchiveManifest
  transcriptPath: string
}

type RestoreArgs = {
  runtime: SessionArchiveRestoreRuntime
  userDataPath: string
  roots: AgentHistoryRoots
  /** The project here; the one the worker was started with when not given. */
  repoSelector: RuntimeRepoSelector | undefined
  taskId: string
  dispatchId: string
  /** The home's generation for this placement; an archive packed under a later one is someone else's. */
  generation: number
  worktreeName: string
  /** Checked before anything is made here: this host can run the archived agent. */
  acceptsAgent: (agent: string) => boolean
}

/**
 * Rebuilds a worker's place on this host from its newest whole archived turn: a new branch at the
 * archived head, a new worktree on it (setup runs on that tree), the uncommitted work laid back,
 * and the agent's transcript where this host's agent resumes it.
 */
export async function restoreSessionArchive(args: RestoreArgs): Promise<RestoredSession> {
  const check = (manifest: SessionArchiveManifest) =>
    conversationManifestOf(manifest, args.dispatchId)
  return rebuildArchivedWorktree(args, check, async (latest) => {
    const manifest = conversationManifestOf(latest.manifest, args.dispatchId)
    const transcriptPath = await restoreTranscript({
      turnDir: latest.dir,
      roots: args.roots,
      manifest,
      targetCwd: latest.cwd
    })
    return { manifest, transcriptPath }
  })
}

/**
 * Rebuilds a moved workspace's worktree on this host from its archive, which carries no
 * conversation: the branch at the archived head with the uncommitted work laid back.
 */
export function restoreWorkspaceArchive(
  args: Omit<RestoreArgs, 'roots' | 'acceptsAgent'>
): Promise<RestoredWorktree> {
  return rebuildArchivedWorktree(
    { ...args, acceptsAgent: () => true },
    () => undefined,
    async () => ({})
  )
}

function conversationManifestOf(
  manifest: SessionArchiveManifest,
  dispatchId: string
): ConversationArchiveManifest {
  const { providerSessionId, providerSessionKey, transcript } = manifest
  if (providerSessionId === null || providerSessionKey === null || transcript === null) {
    throw new OrchestrationError(
      'session_archive_missing',
      `The archive of Dispatch ${dispatchId} carries no conversation to resume. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return { ...manifest, providerSessionId, providerSessionKey, transcript }
}

async function rebuildArchivedWorktree<Extra extends object>(
  args: Omit<RestoreArgs, 'roots'>,
  /** Refuses an archive this restore cannot use, before anything is made here. */
  check: (manifest: SessionArchiveManifest) => unknown,
  finish: (turn: { dir: string; cwd: string; manifest: SessionArchiveManifest }) => Promise<Extra>
): Promise<RestoredWorktree & Extra> {
  const root = await openSessionArchiveRoot(args.userDataPath)
  const latest = await readLatestTurn(dispatchArchiveDir(root, args.taskId, args.dispatchId))
  if (!latest) {
    throw new OrchestrationError(
      'session_archive_missing',
      `No whole archived turn of Dispatch ${args.dispatchId} is reachable from this server's session archive. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const { manifest, dir } = latest
  refuseForeignTurn(manifest, args)
  if (manifest.workspace === 'folder') {
    throw new OrchestrationError(
      'session_archive_missing',
      `The archive of Dispatch ${args.dispatchId} holds a folder, not a worktree. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  check(manifest)
  if (!args.acceptsAgent(manifest.launch.agent)) {
    throw new OrchestrationError(
      'worker_agent_unavailable',
      `The archived worker ran ${manifest.launch.agent}, which this server cannot resume. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const repoSelector = args.repoSelector ?? manifest.repoSelector
  if (!repoSelector) {
    throw new OrchestrationError(
      'invalid_argument',
      `The archived worker names no project; pass --repo for Dispatch ${args.dispatchId}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  const repo = await args.runtime.showRepo(repoSelector)
  // A resent move finds the worktree its earlier try restored; nothing is made twice.
  const earlier = await findRestoredWorktree(repo.path, args.worktreeName, manifest.repo)
  const branch =
    earlier?.branch ??
    (await prepareRestoreBranch(repo.path, dir, manifest.repo, args.worktreeName))
  const created = earlier
    ? { worktree: { id: composeWorktreeId(repo.id, earlier.path), path: earlier.path } }
    : await createOnBranch(args, repoSelector, branch, repo.path)
  const cwd = created.worktree.path
  try {
    if (!earlier?.dirty) {
      await applySnapshot(cwd, manifest.repo)
    }
    const extra = await finish({ dir, cwd, manifest })
    return { worktreeId: created.worktree.id, cwd, branch, manifest, ...extra }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    // The worktree holds the archived commits; it is named so a person can finish or remove it.
    throw new OrchestrationError(
      'session_archive_restore_failed',
      `Restoring Dispatch ${args.dispatchId} stopped after its worktree ${created.worktree.id} (branch ${branch}) was made: ${reason}`
    )
  }
}

/** The worktree on the restore branch; a branch whose worktree could not be made is removed again. */
async function createOnBranch(
  args: { runtime: SessionArchiveRestoreRuntime; worktreeName: string },
  repoSelector: RuntimeRepoSelector,
  branch: string,
  repoPath: string
) {
  try {
    return await args.runtime.createManagedWorktree({
      repoSelector,
      name: args.worktreeName,
      branchNameOverride: branch,
      // The branch was made at the archived head; the worktree opens it as it is.
      branchIntent: 'open-existing-v2',
      runHooks: false,
      setupDecision: 'run',
      activate: false,
      lineage: { noParent: true }
    })
  } catch (error) {
    await deleteRestoreBranch(repoPath, branch)
    throw error
  }
}

/** The turn must be the one asked for, under a generation not newer than this placement's, whole. */
export function refuseForeignTurn(
  manifest: SessionArchiveManifest,
  request: { taskId: string; dispatchId: string; generation: number }
): void {
  const listed = new Set(manifest.files.map((file) => file.path))
  const mismatch =
    manifest.taskId !== request.taskId ||
    manifest.dispatchId !== request.dispatchId ||
    (manifest.repo.bundled && !listed.has(SESSION_ARCHIVE_BUNDLE_FILE))
  if (mismatch) {
    throw new OrchestrationError(
      'session_archive_missing',
      `The archived turn found for Dispatch ${request.dispatchId} is not its own or is incomplete. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (manifest.generation > request.generation) {
    throw new OrchestrationError(
      'consumer_fenced',
      `Dispatch ${request.dispatchId} was archived under a later move than this one. No effects were applied.`,
      { effectsApplied: false }
    )
  }
}
