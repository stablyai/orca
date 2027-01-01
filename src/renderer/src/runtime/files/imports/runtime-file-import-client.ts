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
import { isAbortSignalReason } from '#shared/concurrency/abort-signal-reason'
import { stagedRuntimeUploadByteLength } from '#shared/file-import/runtime-upload-staging-contract'

/** Per-source progress and cancel; a cancelled source is left out of the results, a failed one never is. */
export type RuntimeImportTransfer = {
  /** Aborting it cancels every source that has not finished. */
  signal: AbortSignal
  /** The staged sources in upload order; the other callbacks index into this list. */
  onStart: (sources: { sourcePath: string; name: string; byteLength: number }[]) => void
  /** Aborting it skips or stops just that source; the import goes on with the rest. */
  sourceSignal: (index: number) => AbortSignal
  /** That source's bytes the runtime acknowledged; 0 when its upload begins. */
  onProgress: (index: number, sentBytes: number) => void
  onDone: (index: number, outcome: 'uploaded' | 'failed') => void
}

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
    /** A person dropped these: the first call may wake a host stopped idle. A drop is no user
     *  activation in Chromium, so the recent-gesture default would read it as automatic. */
    wake?: true
    /** Remote uploads only; local imports copy without progress. */
    transfer?: RuntimeImportTransfer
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
  const transfer = options?.transfer
  const expectedEnvironmentRuntimeId = await assertRuntimeFileMutationCapability(
    target,
    expectedEnvironmentPairingRevision,
    options?.wake
  ).catch((error: unknown) => {
    if (!transfer?.signal.aborted) {
      throw error
    }
  })
  // Cancelled before anything was read or sent: skip the scan, and a failed probe is no failure.
  if (transfer?.signal.aborted || expectedEnvironmentRuntimeId === undefined) {
    return { results: [] }
  }
  const assertImportSessionCurrent = createRuntimeImportSessionGuard(
    target.environmentId,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentConnectionGeneration,
    options?.assertCurrent,
    expectedEnvironmentRuntimeId
  )
  let uploadSignals: AbortSignal[] = []
  const importSession: RuntimeFileImportSession = {
    target,
    expectedEnvironmentPairingRevision,
    expectedEnvironmentConnectionGeneration,
    expectedEnvironmentRuntimeId,
    assertCurrent: assertImportSessionCurrent,
    throwIfCancelled: () => {
      if (uploadSignals.every((signal) => signal.aborted)) {
        uploadSignals[0]?.throwIfAborted()
      }
    }
  }
  importSession.assertCurrent()
  const staged = await window.api.fs.stageExternalPathsForRuntimeUpload({
    sourcePaths,
    nameExtensionlessImages: options?.nameExtensionlessImages
  })
  if (transfer?.signal.aborted) {
    return { results: staged.sources.filter((source) => source.status !== 'staged') }
  }
  importSession.assertCurrent()
  const uploads = staged.sources.filter((source) => source.status === 'staged')
  if (transfer) {
    uploadSignals = uploads.map((_, index) =>
      AbortSignal.any([transfer.signal, transfer.sourceSignal(index)])
    )
    transfer.onStart(
      uploads.map((source) => ({
        sourcePath: source.sourcePath,
        name: source.name,
        byteLength: stagedRuntimeUploadByteLength(source)
      }))
    )
  }
  let stagedIndex = -1
  const results: ImportItemResult[] = []
  const reservedNames = new Set<string>()

  // Nothing to upload: creating the destination would leave an empty folder on the host.
  if (uploads.length > 0) {
    try {
      await ensureRuntimeDirectory(context, destinationDir, importSession)
      await ensureRuntimeDropStagingIgnored(context, destinationDir, importSession)
    } catch (error) {
      // All cancelled: the loop below skips every source.
      if (!isAbortSignalReason(uploadSignals[0], error)) {
        throw error
      }
    }
    // The ignore step swallows a stale session; re-check before results that never reach the host.
    importSession.assertCurrent()
  }

  for (const source of staged.sources) {
    if (source.status !== 'staged') {
      results.push(source)
      continue
    }
    const index = ++stagedIndex
    const uploadSignal = uploadSignals.at(index)
    // Cancelled while it waited: nothing was sent for it.
    if (uploadSignal?.aborted) {
      continue
    }
    let createdDirectoryImportRoot: string | null = null
    let sourceSentBytes = 0
    transfer?.onProgress(index, 0)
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
            ).finally(() => uploadSignal?.throwIfAborted())) || reservedNames.has(n)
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
      const batch = new RuntimeFolderUploadBatch(uploadSignal)
      try {
        for (const entry of source.entries) {
          uploadSignal?.throwIfAborted()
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
          let fileSentBytes = 0
          const fileTransfer = transfer &&
            uploadSignal && {
              signal: uploadSignal,
              // A folder's small files upload side by side, so each adds only its own new bytes.
              onProgress: (sentBytes: number) => {
                sourceSentBytes += sentBytes - fileSentBytes
                fileSentBytes = sentBytes
                transfer.onProgress(index, sourceSentBytes)
              }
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
                  : 'local'),
              fileTransfer
            )
          )
        }
      } finally {
        // Rollback must not race an upload; an earlier file's failure replaces a later one.
        await batch.settle()
      }
      // A committed file stays on the host, so only a folder can still be cancelled and removed here.
      if (source.kind === 'directory' || batch.cancelled) {
        uploadSignal?.throwIfAborted()
      }
      reservedNames.add(finalName)
      results.push({
        sourcePath: source.sourcePath,
        status: 'imported',
        destPath,
        kind: source.kind,
        renamed: finalName !== source.name
      })
      transfer?.onDone(index, 'uploaded')
    } catch (error) {
      // Only the cancel itself is dropped; a failure that lands after the click is still reported.
      let failure = isAbortSignalReason(uploadSignal, error) ? null : error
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
        ).catch((rollbackError: unknown) => {
          // A cancelled folder that could not be removed is still on the host.
          failure ??= rollbackError
        })
      }
      if (failure === null) {
        continue
      }
      results.push({
        sourcePath: source.sourcePath,
        status: 'failed',
        reason: errorMessage(failure)
      })
      transfer?.onDone(index, 'failed')
    }
  }

  return { results }
}
