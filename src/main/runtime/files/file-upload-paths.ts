import { rm } from 'node:fs/promises'
import { basename } from 'node:path'
import { ChatCaptureAccessError, resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'
import type { RuntimeFileCommandHost } from './file-command-host'
import { assertRuntimeFileMutationExpectation } from './file-mutation-expectation'
import { requireLocalRuntimeFileRoute, resolveFileExplorerPaths } from './file-target'

export async function resolveUploadPaths(
  host: Pick<RuntimeFileCommandHost, 'requireStore' | 'resolveRuntimeFileTarget'>,
  worktreeSelector: string,
  tempRelativePath: string,
  finalRelativePath: string,
  expectedSshConnectionGeneration?: number,
  expectedSshTargetId?: string,
  expectedExecutionHostId?: string
) {
  const [tempTarget, finalTarget] = await resolveFileExplorerPaths(host, worktreeSelector, [
    tempRelativePath,
    finalRelativePath
  ])
  assertRuntimeFileMutationExpectation(
    tempTarget.executionHostId,
    expectedExecutionHostId,
    expectedSshTargetId,
    expectedSshConnectionGeneration
  )
  requireLocalRuntimeFileRoute(tempTarget)
  const store = host.requireStore()
  const access = { mutation: true }
  // Never remove a rejected source. The first upload chunk is subject to this same policy.
  const tempPath = await resolveRuntimeAuthorizedPath(tempTarget.path, store, access)
  try {
    const finalPath = await resolveRuntimeAuthorizedPath(finalTarget.path, store, access)
    return { tempPath, finalPath }
  } catch (error) {
    const name = basename(tempPath)
    if (
      error instanceof ChatCaptureAccessError &&
      /^\.orca-(save|upload)-[a-z0-9]+-[a-z0-9]+$/.test(name) &&
      name === basename(tempTarget.path) &&
      tempPath ===
        (await resolveRuntimeAuthorizedPath(tempTarget.path, store, {
          ...access,
          preserveSymlink: true
        }))
    ) {
      await rm(tempPath, { force: true })
    }
    throw error
  }
}
