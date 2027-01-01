import { assertRuntimeFileMutationExpectation } from './file-mutation-expectation'
import { formatEditorText } from './format-editor-text'
import {
  requireLocalRuntimeFileRoute,
  requireRuntimeFileProvider,
  resolveFileExplorerPath,
  resolveFileExplorerPaths,
  runtimeFileRouteForTarget
} from './file-target'
import type { RuntimeFileCommandHost } from './file-command-host'
import { resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'
import { constants, copyFile, mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { FileBytesWritePrecondition } from '#shared/file-write/file-bytes-write'
import { replaceLocalFileBytesIfUnchanged } from '../../filesystem/local-file-io/local-disk-bytes-replace'
import { assertWindowsUsableNewPath } from '../../filesystem/windows-entry-name'
import type {
  FileWriteDiskPrecondition,
  FileWriteResult
} from '#shared/file-write/file-write-disk-precondition'

type RuntimeFileMutationHost = Pick<
  RuntimeFileCommandHost,
  'requireStore' | 'resolveRuntimeFileTarget' | 'beforeEditorSave'
>

const MAX_RENAME_OPERATIONS = 1024
const RENAME_OPERATION_TTL_MS = 15 * 60 * 1000

type RenameOperationEntry = {
  oldPath: string
  newPath: string
  createdAt: number
  promise: Promise<{ ok: true }>
}

export class RuntimeFileMutations {
  private readonly renameOperations = new Map<string, RenameOperationEntry>()

  constructor(private readonly host: RuntimeFileMutationHost) {}

  private pruneRenameOperations(now: number): void {
    for (const [key, entry] of this.renameOperations) {
      if (now - entry.createdAt >= RENAME_OPERATION_TTL_MS) {
        this.renameOperations.delete(key)
      }
    }
    while (this.renameOperations.size >= MAX_RENAME_OPERATIONS) {
      const oldest = this.renameOperations.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.renameOperations.delete(oldest)
    }
  }

  async formatFileExplorerText(
    worktreeSelector: string,
    relativePath: string,
    text: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ) {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    return formatEditorText(this.host.requireStore(), target, text, () => {
      if (runtimeFileRouteForTarget(target).kind !== 'local') {
        throw new Error('Format on Save does not support SSH-hosted files yet.')
      }
    })
  }

  async writeFileExplorerFile(
    worktreeSelector: string,
    relativePath: string,
    content: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string,
    diskPrecondition?: FileWriteDiskPrecondition,
    /** A teammate's save: never the owner's memory change, which only the owner makes. */
    teammate = false
  ): Promise<FileWriteResult> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    const provider = requireRuntimeFileProvider(target, this.host)
    let saved: ((saved: string) => void) | null | undefined
    // Only an authorized path is looked at, as the desktop save does.
    const result = await provider.writeFileWithDiskPrecondition(
      target.path,
      content,
      diskPrecondition,
      async (path) => {
        saved = teammate ? null : await this.host.beforeEditorSave?.(path)
      }
    )
    if (result.ok) {
      saved?.(content)
    }
    return result
  }

  async writeFileExplorerFileBase64(
    worktreeSelector: string,
    relativePath: string,
    contentBase64: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).writeFileBase64(target.path, contentBase64)
    return { ok: true }
  }

  async writeFileExplorerFileBase64Chunk(
    worktreeSelector: string,
    relativePath: string,
    contentBase64: string,
    append: boolean,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string,
    createMode?: number
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    const provider = requireRuntimeFileProvider(target, this.host)
    await provider.writeFileBase64Chunk(target.path, contentBase64, append, createMode)
    return { ok: true }
  }

  async createFileExplorerFile(
    worktreeSelector: string,
    relativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).createFile(target.path)
    return { ok: true }
  }

  async createFileExplorerDir(
    worktreeSelector: string,
    relativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).createDir(target.path)
    return { ok: true }
  }

  async createFileExplorerDirNoClobber(
    worktreeSelector: string,
    relativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(target, this.host).createDirNoClobber(target.path)
    return { ok: true }
  }

  async commitFileExplorerUpload(
    worktreeSelector: string,
    tempRelativePath: string,
    finalRelativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const [tempTarget, finalTarget] = await resolveFileExplorerPaths(this.host, worktreeSelector, [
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
    // Commit resolved temp/final paths, not symlink-preserving spellings.
    const store = this.host.requireStore()
    const tempPath = await resolveRuntimeAuthorizedPath(tempTarget.path, store)
    const finalPath = await resolveRuntimeAuthorizedPath(finalTarget.path, store)
    await assertWindowsUsableNewPath(finalPath)
    await mkdir(dirname(finalPath), { recursive: true })
    await copyFile(tempPath, finalPath, constants.COPYFILE_EXCL)
    await rm(tempPath, { force: true })
    return { ok: true }
  }

  /** Atomically replaces a file with an uploaded temp file unless its bytes changed meanwhile. */
  async replaceFileExplorerFileWithUpload(
    worktreeSelector: string,
    tempRelativePath: string,
    finalRelativePath: string,
    precondition: FileBytesWritePrecondition,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<FileWriteResult> {
    const [tempTarget, finalTarget] = await resolveFileExplorerPaths(this.host, worktreeSelector, [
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
    const store = this.host.requireStore()
    const tempPath = await resolveRuntimeAuthorizedPath(tempTarget.path, store)
    const finalPath = await resolveRuntimeAuthorizedPath(finalTarget.path, store)
    try {
      return await replaceLocalFileBytesIfUnchanged(
        finalPath,
        (replacement) => copyFile(tempPath, replacement),
        precondition
      )
    } finally {
      await rm(tempPath, { force: true })
    }
  }

  async renameFileExplorerPath(
    worktreeSelector: string,
    oldRelativePath: string,
    newRelativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string,
    operationId?: string
  ): Promise<{ ok: true }> {
    const [oldTarget, newTarget] = await resolveFileExplorerPaths(this.host, worktreeSelector, [
      oldRelativePath,
      newRelativePath
    ])
    assertRuntimeFileMutationExpectation(
      oldTarget.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    const provider = requireRuntimeFileProvider(oldTarget, this.host)
    if (!operationId) {
      await provider.renameNoClobber(oldTarget.path, newTarget.path)
      return { ok: true }
    }
    const now = Date.now()
    this.pruneRenameOperations(now)
    const key = `${oldTarget.executionHostId}\0${operationId}`
    const existing = this.renameOperations.get(key)
    if (existing) {
      if (existing.oldPath !== oldTarget.path || existing.newPath !== newTarget.path) {
        throw new Error('Rename operation ID was already used for a different path.')
      }
      return await existing.promise
    }
    const promise = (async (): Promise<{ ok: true }> => {
      await provider.renameNoClobber(oldTarget.path, newTarget.path)
      return { ok: true }
    })()
    const entry: RenameOperationEntry = {
      oldPath: oldTarget.path,
      newPath: newTarget.path,
      createdAt: now,
      promise
    }
    this.renameOperations.set(key, entry)
    try {
      return await promise
    } catch (error) {
      if (this.renameOperations.get(key) === entry) {
        this.renameOperations.delete(key)
      }
      throw error
    }
  }

  async copyFileExplorerPath(
    worktreeSelector: string,
    sourceRelativePath: string,
    destinationRelativePath: string,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const [sourceTarget, destinationTarget] = await resolveFileExplorerPaths(
      this.host,
      worktreeSelector,
      [sourceRelativePath, destinationRelativePath]
    )
    assertRuntimeFileMutationExpectation(
      sourceTarget.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    await requireRuntimeFileProvider(sourceTarget, this.host).copy(
      sourceTarget.path,
      destinationTarget.path
    )
    return { ok: true }
  }

  async deleteFileExplorerPath(
    worktreeSelector: string,
    relativePath: string,
    recursive?: boolean,
    expectedSshConnectionGeneration?: number,
    expectedSshTargetId?: string,
    expectedExecutionHostId?: string
  ): Promise<{ ok: true }> {
    const target = await resolveFileExplorerPath(this.host, worktreeSelector, relativePath)
    assertRuntimeFileMutationExpectation(
      target.executionHostId,
      expectedExecutionHostId,
      expectedSshTargetId,
      expectedSshConnectionGeneration
    )
    // Remote runtimes have no client Trash; callers confirm this permanent delete.
    await requireRuntimeFileProvider(target, this.host).deletePath(target.path, recursive)
    return { ok: true }
  }
}
