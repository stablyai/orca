import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { relativePathInsideRoot } from '../../../../../shared/file-access/cross-platform-path'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { DetectedWorktreeListResult, Worktree } from '../../../../../shared/worktree/types'
import {
  callRuntimeEnvelope,
  callRuntimeResult,
  withRuntimeWorktreeOwner
} from '../../runtime/client/web-runtime-calls'
import type {
  WebRuntimeEnvelopeCaller,
  WebRuntimeResultCaller
} from '../../runtime/client/web-runtime-calls'
import {
  assertActiveEnvironment,
  requireActiveEnvironment,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'

const WEB_RUNTIME_WORKTREE_LIST_LIMIT = 10_000

export async function listAllRuntimeDetectedWorktrees(
  callResult: WebRuntimeResultCaller = callRuntimeResult,
  callEnvelope: WebRuntimeEnvelopeCaller = callRuntimeEnvelope,
  useCache = true,
  expectedEnvironmentId = requireActiveEnvironment().id
): Promise<Worktree[]> {
  if (
    useCache &&
    webRuntimeState.cachedDetectedWorktrees &&
    Date.now() - webRuntimeState.cachedDetectedWorktrees.loadedAt < 5_000
  ) {
    return webRuntimeState.cachedDetectedWorktrees.worktrees
  }

  assertActiveEnvironment(expectedEnvironmentId)
  const repos = (
    await callResult<Extract<RpcResultByMethod['repo.list'], { repos: unknown }>>('repo.list')
  ).repos
  const detectedLists = await Promise.all(
    repos.map((repo) =>
      callRuntimeDetectedWorktrees(repo.id, expectedEnvironmentId, callResult, callEnvelope)
    )
  )
  const worktrees = detectedLists.flatMap((result) => result.worktrees)
  assertActiveEnvironment(expectedEnvironmentId)
  if (useCache) {
    webRuntimeState.cachedDetectedWorktrees = { loadedAt: Date.now(), worktrees }
  }
  return worktrees
}

export async function callRuntimeDetectedWorktrees(
  repoId: string,
  expectedEnvironmentId = requireActiveEnvironment().id,
  callResult: WebRuntimeResultCaller = callRuntimeResult,
  callEnvelope: WebRuntimeEnvelopeCaller = callRuntimeEnvelope
): Promise<DetectedWorktreeListResult> {
  assertActiveEnvironment(expectedEnvironmentId)
  const hostId = toRuntimeExecutionHostId(expectedEnvironmentId)
  const response = await callEnvelope(
    'worktree.detectedList',
    { repo: repoId, acceptRepoCatalogKind: true },
    15_000
  )
  if (response.ok) {
    return {
      ...response.result,
      worktrees: response.result.worktrees.map((worktree) =>
        withRuntimeWorktreeOwner(worktree, hostId)
      )
    }
  }
  if (!isMethodMissing(response.error, HOSTS_BEFORE.v1_4_22)) {
    throw new Error(response.error.message)
  }

  assertActiveEnvironment(expectedEnvironmentId)
  const legacy = await callResult(
    'worktree.list',
    { repo: repoId, limit: WEB_RUNTIME_WORKTREE_LIST_LIMIT },
    15_000
  )
  return toLegacyDetectedWorktreeResult(
    repoId,
    legacy.worktrees.map((worktree) => withRuntimeWorktreeOwner(worktree, hostId))
  )
}

export function toLegacyDetectedWorktreeResult(
  repoId: string,
  worktrees: Worktree[]
): DetectedWorktreeListResult {
  return {
    repoId,
    authoritative: true,
    source: 'session-fallback',
    worktrees: worktrees.map((worktree) => ({
      ...worktree,
      ownership: 'orca-managed',
      selectedCheckout: false,
      visible: true
    }))
  }
}

export function isMissingPathError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  return /\bENOENT\b|not found|no such file/i.test(error.message)
}

export async function resolveRuntimeWorktreeByPath(
  worktreePath: string,
  callResult: WebRuntimeResultCaller = callRuntimeResult,
  callEnvelope: WebRuntimeEnvelopeCaller = callRuntimeEnvelope,
  useDetectedWorktreeCache = true,
  expectedEnvironmentId = requireActiveEnvironment().id
): Promise<Worktree> {
  // Why: hidden-but-open worktrees must still resolve, but `worktree.list` is sidebar-visible only — resolve via detected rows.
  const worktrees = await listAllRuntimeDetectedWorktrees(
    callResult,
    callEnvelope,
    useDetectedWorktreeCache,
    expectedEnvironmentId
  )
  const match = worktrees
    .map((worktree) => ({
      worktree,
      relativePath: relativePathInsideRoot(worktree.path, worktreePath)
    }))
    .filter((entry) => entry.relativePath !== null)
    .sort((a, b) => b.worktree.path.length - a.worktree.path.length)[0]
  if (!match) {
    throw new Error(`No runtime worktree owns ${worktreePath}`)
  }
  return match.worktree
}

export async function resolveRuntimeFilePath(
  filePath: string,
  preferredWorktreePath?: string,
  callResult: WebRuntimeResultCaller = callRuntimeResult,
  callEnvelope: WebRuntimeEnvelopeCaller = callRuntimeEnvelope,
  useDetectedWorktreeCache = true,
  expectedEnvironmentId = requireActiveEnvironment().id
): Promise<{ worktree: Worktree; relativePath: string }> {
  const worktree = preferredWorktreePath
    ? await resolveRuntimeWorktreeByPath(
        preferredWorktreePath,
        callResult,
        callEnvelope,
        useDetectedWorktreeCache,
        expectedEnvironmentId
      )
    : await resolveRuntimeWorktreeByPath(
        filePath,
        callResult,
        callEnvelope,
        useDetectedWorktreeCache,
        expectedEnvironmentId
      )
  const relativePath = relativePathInsideRoot(worktree.path, filePath)
  if (relativePath === null) {
    throw new Error(`File is outside runtime worktree: ${filePath}`)
  }
  return { worktree, relativePath }
}
