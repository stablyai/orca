import { groupedBy } from '#shared/collections/grouped-by'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import {
  capturePathExistence,
  HOST_PATH_EXISTENCE_BATCH_CAPABILITY,
  HOST_PATH_EXISTENCE_MAX_LENGTH,
  PATH_EXISTENCE_BATCH_CAPABILITY,
  requirePathExistenceResults,
  type PathExistenceResult
} from '#shared/file-access/path-existence-batch'
import type { RuntimeFileOperationArgs } from '../runtime-file-client-types'
import { assertLocalFilesystemFallbackAllowed, getRemoteFileArgs } from '../runtime-file-routing'
import { isMissingRuntimePathError, runtimePathExists } from './runtime-file-metadata-client'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import {
  runtimeEnvironmentSupportsCapabilities,
  runtimeEnvironmentSupportsCapability
} from '../../rpc/compatibility/runtime-capability-proof'
import { observedRuntimeEnvironmentRuntimeId } from '../../rpc/compatibility/runtime-compatibility-cache'
import { runtimeTargetEnvironmentId } from '../../rpc/targets/runtime-client-target'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'

// Machine token, not UI copy: callers treat any error row as "cannot tell".
const UNVERIFIABLE_PATH_EXISTENCE = 'unverifiable'

/**
 * `codedAbsenceOnly`: report `exists: false` only from a per-path ENOENT, never from a message match
 * or a whole-request "not found"; anything less certain comes back as an error row.
 */
export async function runtimePathsExist(
  context: RuntimeFileOperationArgs,
  paths: string[],
  expectedPairingRevision?: number,
  options: { codedAbsenceOnly?: boolean } = {}
): Promise<PathExistenceResult[]> {
  const unverifiable = (): PathExistenceResult[] =>
    paths.map(() => ({ error: UNVERIFIABLE_PATH_EXISTENCE }))
  const routes = paths.map((path) => getRemoteFileArgs(context, path))
  const first = routes[0]
  const expectedEnvironmentPairingRevision = first
    ? captureRuntimeEnvironmentRequestRevision(first.target.environmentId, expectedPairingRevision)
    : undefined
  const fallback = async (): Promise<PathExistenceResult[]> =>
    options.codedAbsenceOnly
      ? unverifiable()
      : Promise.all(
          paths.map((path) =>
            capturePathExistence(() =>
              runtimePathExists(context, path, expectedEnvironmentPairingRevision)
            )
          )
        )
  if (!first || routes.some((route) => !route)) {
    if (routes.every((route) => !route) && window.api.fs.pathsExist) {
      // Scalar routing performs the same ownership fence before local IPC.
      assertLocalFilesystemFallbackAllowed(context)
      return requirePathExistenceResults(
        await window.api.fs.pathsExist({ filePaths: paths, connectionId: context.connectionId }),
        paths.length
      )
    }
    return fallback()
  }
  try {
    if (
      !(await runtimeEnvironmentSupportsCapability(
        first.target.environmentId,
        PATH_EXISTENCE_BATCH_CAPABILITY,
        15_000
      ))
    ) {
      return await fallback()
    }
    const groups = groupedBy([...paths.keys()], (index) => routes[index]!.worktreeSelector)
    const results = Array<PathExistenceResult>(paths.length)
    await Promise.all(
      Array.from(groups, async ([worktree, indexes]) => {
        const reply = await callRuntimeRpc(
          first.target,
          'files.pathsExist',
          { worktree, relativePaths: indexes.map((index) => routes[index]!.relativePath) },
          { timeoutMs: 15_000, expectedEnvironmentPairingRevision }
        ).catch((error: unknown) => {
          // A missing, refused or slow scratch root can fail while the workspace still answers.
          if (
            groups.size > 1 &&
            (hasRuntimeRpcErrorCode(error, 'selector_not_found') ||
              hasRuntimeRpcErrorCode(error, 'path_not_found') ||
              hasRuntimeRpcErrorCode(error, 'runtime_timeout'))
          ) {
            return indexes.map(() => ({ error: UNVERIFIABLE_PATH_EXISTENCE }))
          }
          if (
            !options.codedAbsenceOnly &&
            !isMethodMissing(error, HOSTS_BEFORE.v1_4_204) &&
            isMissingRuntimePathError(error)
          ) {
            return indexes.map(() => ({ exists: false }))
          }
          throw error
        })
        const rows = requirePathExistenceResults(reply, indexes.length)
        indexes.forEach((index, rowIndex) => {
          results[index] = rows[rowIndex]!
        })
      })
    )
    if (options.codedAbsenceOnly) {
      return results
    }
    // Preserve runtimePathExists's legacy missing-error interpretation.
    return results.map((row) =>
      'error' in row && isMissingRuntimePathError(row.error) ? { exists: false } : row
    )
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_204)) {
      return fallback()
    }
    if (!options.codedAbsenceOnly && isMissingRuntimePathError(error)) {
      return paths.map(() => ({ exists: false }))
    }
    throw error
  }
}

const UNSUPPORTED_HOST_PATHS_EXIST_MAX = 32
const unsupportedHostPathsExistByEnvironment = new Map<
  string,
  { revision: number | undefined; runtimeId: string | undefined }
>()

function rememberUnsupportedHostPathsExist(
  environmentId: string,
  revision: number | undefined,
  runtimeId: string | undefined
): void {
  unsupportedHostPathsExistByEnvironment.delete(environmentId)
  unsupportedHostPathsExistByEnvironment.set(environmentId, { revision, runtimeId })
  while (unsupportedHostPathsExistByEnvironment.size > UNSUPPORTED_HOST_PATHS_EXIST_MAX) {
    const oldest = unsupportedHostPathsExistByEnvironment.keys().next().value
    if (oldest === undefined) {
      break
    }
    unsupportedHostPathsExistByEnvironment.delete(oldest)
  }
}

/**
 * Batched stat-only check for paired-host paths outside the workspace.
 * Older hosts lacking `files.hostPathsExist` return `false` with 0 grant-minting fallbacks.
 */
export async function runtimeHostPathsExist(
  context: RuntimeFileOperationArgs,
  paths: string[],
  expectedPairingRevision?: number,
  options: { filesOnly?: boolean } = {}
): Promise<PathExistenceResult[]> {
  const environmentId = runtimeTargetEnvironmentId(context.target)
  if (!environmentId || !context.worktreeId || context.connectionId || paths.length === 0) {
    return paths.map(() => ({ exists: false }))
  }
  const queryIndexes: number[] = []
  const queryPaths: string[] = []
  const results: PathExistenceResult[] = paths.map(() => ({ exists: false }))
  for (let i = 0; i < paths.length; i += 1) {
    const path = paths[i]!
    // Why: an unprompted stat of a network share can send the user's credentials to its server,
    // and oversized paths must not fail valid sibling paths in the same RPC batch.
    if (
      path.length > 0 &&
      path.length <= HOST_PATH_EXISTENCE_MAX_LENGTH &&
      !/^[\\/]{2}/.test(path)
    ) {
      queryIndexes.push(i)
      queryPaths.push(path)
    }
  }
  if (queryPaths.length === 0) {
    return results
  }

  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    environmentId,
    expectedPairingRevision
  )
  const runtimeId = observedRuntimeEnvironmentRuntimeId(environmentId)
  const cachedUnsupported = unsupportedHostPathsExistByEnvironment.get(environmentId)
  if (
    cachedUnsupported &&
    cachedUnsupported.revision === expectedEnvironmentPairingRevision &&
    cachedUnsupported.runtimeId === runtimeId
  ) {
    return results
  }

  // Why optional: keep the cached status on older hosts so passive link checks do not re-probe status.get every turn.
  const [supported] = await runtimeEnvironmentSupportsCapabilities(
    environmentId,
    [HOST_PATH_EXISTENCE_BATCH_CAPABILITY],
    15_000,
    [HOST_PATH_EXISTENCE_BATCH_CAPABILITY]
  )
  if (!supported) {
    return results
  }

  try {
    const answered = requirePathExistenceResults(
      await callRuntimeRpc(
        context.target,
        'files.hostPathsExist',
        {
          worktree: toRuntimeWorktreeSelector(context.worktreeId),
          paths: queryPaths,
          ...(options.filesOnly ? { filesOnly: true } : {})
        },
        { timeoutMs: 15_000, expectedEnvironmentPairingRevision }
      ),
      queryPaths.length
    )
    for (let i = 0; i < queryIndexes.length; i += 1) {
      results[queryIndexes[i]!] = answered[i]!
    }
    return results
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_310)) {
      rememberUnsupportedHostPathsExist(
        environmentId,
        expectedEnvironmentPairingRevision,
        observedRuntimeEnvironmentRuntimeId(environmentId)
      )
      return results
    }
    throw error
  }
}
