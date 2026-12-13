import {
  capturePathExistence,
  type PathExistenceResult
} from '../../../shared/file-access/path-existence-batch'
import { isPathAbsentError } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  requireRuntimeReadFileProvider,
  type RuntimeFileExplorerPath,
  type RuntimeLocalFileHost
} from './file-target'

export async function readRuntimeFilePathExistence(
  targets: readonly RuntimeFileExplorerPath[],
  host: RuntimeLocalFileHost,
  options: { allowProjectFolderLinks?: boolean } = {}
): Promise<PathExistenceResult[]> {
  if (targets.length === 0) {
    return []
  }
  // Reuse shared ancestor authorization across a batch without caching per-file symlink targets.
  const ancestorAuthCache =
    options.allowProjectFolderLinks === true
      ? new Map<string, Promise<string | undefined>>()
      : undefined
  const provider = requireRuntimeReadFileProvider(targets[0], host, {
    ...options,
    ancestorAuthCache
  })
  if (provider.pathsExist) {
    return provider.pathsExist(targets.map((target) => target.path))
  }
  return Promise.all(
    targets.map((target) =>
      capturePathExistence(async () => {
        try {
          await provider.stat(target.path)
          return true
        } catch (error) {
          if (isPathAbsentError(error)) {
            return false
          }
          throw error
        }
      })
    )
  )
}
