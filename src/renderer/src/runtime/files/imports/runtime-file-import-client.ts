import { joinPath } from '@/lib/path'
import type { ImportItemResult } from '#shared/file-import/filesystem-import-result'
import { deconflictCopyName } from '#shared/file-import/import-copy-name'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import type { RuntimeFileOperationArgs } from '../runtime-file-client-types'
import { captureRuntimeEnvironmentRequestRevision } from '../../rpc/environment-revisions/runtime-environment-revision'
import { runtimePathExists } from '../metadata/runtime-file-metadata-client'
import {
  assertRuntimeFileMutationCapability,
  callRuntimeFileImportMutation,
  createRuntimeImportSessionGuard,
  type RuntimeFileImportSession
} from '../mutations/runtime-file-mutation-rpc'
import {
  getRemoteFileArgs,
  joinRuntimeRelativePath,
  withSshMutationExpectation,
  localAccess
} from '../runtime-file-routing'
import {
  ensureRuntimeDirectory,
  ensureRuntimeDropStagingIgnored,
  uploadRuntimeFileWithoutClobber
} from './runtime-file-upload-client'
import { RuntimeFolderUploadBatch } from './runtime-folder-upload-batch'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import type { LocalFileAccess } from '#shared/file-access/local-file-access'
import { errorMessage } from '#shared/errors/error-message'

export async function importExternalPathsToRuntime(
  context: RuntimeFileOperationArgs,
  sourcePaths: string[],
  destinationDir: string,
  options?: {
    ensureDestinationDir?: boolean
    /** The caller's fence, told the runtime the import's probe proved once it has one. */
    assertCurrent?: (provenRuntimeId?: string) => void
    /** Local imports only; remote destinations stay root-relative. */
    access?: LocalFileAccess
    /** Remote `.orca/drops` uploads: name an extensionless image by its bytes. */
    nameExtensionlessImages?: boolean
    /** Skip nested symlinks inside directory sources instead of rejecting the whole folder. */
    skipNestedSymlinks?: boolean
    /** A person dropped these: the first call may wake a host stopped idle. A drop is no user
     *  activation in Chromium, so the recent-gesture default would read it as automatic. */
    wake?: true
  }
): Promise<{ results: ImportItemResult[] }> {
  const target = context.target
  if (target.kind !== 'environment' || !context.worktreeId || !context.worktreePath) {
    return window.api.fs.importExternalPaths(
      withSshMutationExpectation(context, {
        sourcePaths,
        destDir: destinationDir,
        connectionId: context.connectionId,
        ensureDir: options?.ensureDestinationDir,
        ...localAccess(context.connectionId, options?.access)
      })
    )
  }

  const { worktreeId } = context
  const destinationArgs = getRemoteFileArgs(context, destinationDir)
  if (!destinationArgs) {
    throw new Error('Destination is outside the active runtime worktree')
  }

  const expectedEnvironmentPairingRevision = captureRuntimeEnvironmentRequestRevision(
    target.environmentId
  )
  const expectedEnvironmentConnectionGeneration = getRuntimeEnvironmentConnectionGeneration(
    target.environmentId
  )
  const expectedEnvironmentRuntimeId = await assertRuntimeFileMutationCapability(
    target,
    expectedEnvironmentPairingRevision,
    options?.wake
  )
  const assertImportSessionCurrent = createRuntimeImportSessionGuard(
    target.environmentId,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentConnectionGeneration,
    options?.assertCurrent,
    expectedEnvironmentRuntimeId
  )
  const importSession: RuntimeFileImportSession = {
    target,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentConnectionGeneration,
    expectedEnvironmentRuntimeId,
    assertCurrent: assertImportSessionCurrent
  }
  importSession.assertCurrent()
  const staged = await window.api.fs.stageExternalPathsForRuntimeUpload({
    sourcePaths,
    nameExtensionlessImages: options?.nameExtensionlessImages,
    skipNestedSymlinks: options?.skipNestedSymlinks
  })
  importSession.assertCurrent()
  const results: ImportItemResult[] = []
  const reservedNames = new Set<string>()

  // Nothing to upload: creating the destination would leave an empty folder on the host.
  if (staged.sources.some((source) => source.status === 'staged')) {
    await ensureRuntimeDirectory(context, destinationDir, importSession)
    await ensureRuntimeDropStagingIgnored(context, destinationDir, importSession)
    // The ignore step swallows a stale session; re-check before results that never reach the host.
    importSession.assertCurrent()
  }

  for (const source of staged.sources) {
    if (source.status !== 'staged') {
      results.push(source)
      continue
    }
    let createdDirectoryImportRoot: string | null = null
    try {
      const finalName = await deconflictCopyName(
        source.name,
        async (n) => {
          importSession.assertCurrent()
          return (
            (await runtimePathExists(
              context,
              joinPath(destinationDir, n),
              importSession.expectedEnvironmentPairingRevision
            )) || reservedNames.has(n)
          )
        },
        { isDirectory: source.kind === 'directory' }
      )
      const destPath = joinPath(destinationDir, finalName)
      const destRelativePath = joinRuntimeRelativePath(
        destinationArgs.relativePath,
        finalName,
        context.worktreePath
      )
      const batch = new RuntimeFolderUploadBatch()
      try {
        for (const entry of source.entries) {
          const entryRelativePath = joinRuntimeRelativePath(
            destRelativePath,
            entry.relativePath,
            context.worktreePath
          )
          if (entry.kind === 'directory') {
            batch.throwIfFailed()
            await callRuntimeFileImportMutation(
              importSession,
              'files.createDirNoClobber',
              withSshMutationExpectation(context, {
                worktree: toRuntimeWorktreeSelector(context.worktreeId),
                relativePath: entryRelativePath
              }),
              15_000
            )
            if (source.kind === 'directory' && entry.relativePath === '') {
              createdDirectoryImportRoot = entryRelativePath
            }
            continue
          }
          await batch.add(entry.byteLength, () =>
            uploadRuntimeFileWithoutClobber(
              importSession,
              worktreeId,
              entryRelativePath,
              {
                sourceRootPath: source.sourcePath,
                entryRelativePath: entry.relativePath,
                expected: {
                  byteLength: entry.byteLength,
                  inode: entry.inode,
                  deviceId: entry.deviceId,
                  modifiedAtMs: entry.modifiedAtMs
                }
              },
              context.expectedSshConnectionGeneration,
              context.expectedSshTargetId,
              context.expectedExecutionHostId ??
                (context.expectedSshTargetId
                  ? `ssh:${encodeURIComponent(context.expectedSshTargetId)}`
                  : 'local')
            )
          )
        }
      } finally {
        // Rollback must not race an upload; an earlier file's failure replaces a later one.
        await batch.settle()
      }
      reservedNames.add(finalName)
      results.push({
        sourcePath: source.sourcePath,
        status: 'imported',
        destPath,
        kind: source.kind,
        renamed: finalName !== source.name,
        ...(source.skippedSymlinkCount && source.skippedSymlinkCount > 0
          ? { skippedSymlinkCount: source.skippedSymlinkCount }
          : {})
      })
    } catch (error) {
      if (createdDirectoryImportRoot) {
        // Match local directory rollback: remove the no-clobber root after partial nested runtime upload failure.
        await callRuntimeFileImportMutation(
          importSession,
          'files.delete',
          withSshMutationExpectation(context, {
            worktree: toRuntimeWorktreeSelector(context.worktreeId),
            relativePath: createdDirectoryImportRoot,
            recursive: true
          }),
          15_000,
          { background: true }
        ).catch(() => {})
      }
      results.push({
        sourcePath: source.sourcePath,
        status: 'failed',
        reason: errorMessage(error)
      })
    }
  }

  return { results }
}
