import { constants, lstat, mkdir, open, readdir, stat, writeFile } from 'node:fs/promises'
import { copyFile, rm } from '../../filesystem/asar-transparent-fs'
import { dirname } from 'node:path'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import {
  readAuthorizedDocPreviewFile,
  readAuthorizedDocPreviewFileChunk
} from '../../../shared/document-preview/doc-preview-file-access'
import { renameLocalPathSerializedByDestination } from '../../filesystem/destination-serialized-local-rename'
import type { resolveAuthorizedPath as ResolveAuthorizedPath } from '../../ipc/filesystem/access/filesystem-auth'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import {
  createLocalDir,
  createLocalFile
} from '../../filesystem/local-file-io/filesystem-create-path'
import { assertWindowsUsableEntryName } from '../../filesystem/windows-entry-name'
import { classifyFilesystemDirectoryEntries } from '../../filesystem/local-file-io/filesystem-symlink-directory-entries'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { IFilesystemProvider } from './provider-contract'
import type {
  FileWriteDiskPrecondition,
  FileWriteResult
} from '../../../shared/file-write/file-write-disk-precondition'
import { writeLocalTextFileWithDiskPrecondition } from '../../filesystem/local-file-io/local-disk-write-precondition'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'

export type LocalFilesystemProviderOptions = {
  /** Read lazily so a call that fails earlier never touches the store. */
  requireStore(): RuntimeStore
  /** Injected: the auth layer reaches the host router, so importing it here would be a cycle. */
  resolveAuthorizedPath: typeof ResolveAuthorizedPath
}

/** Local twins for runtime commands; reads/listing/watching retain call sites with different limits/shapes. */
export type LocalFilesystemProvider = Required<
  Pick<IFilesystemProvider, 'listMarkdownDocuments' | 'readDocPreviewFileChunk'>
> &
  Pick<
    IFilesystemProvider,
    | 'readDir'
    | 'readDocPreviewFile'
    | 'writeFile'
    | 'writeFileBase64'
    | 'writeFileBase64Chunk'
    | 'pathsExist'
    | 'stat'
    | 'deletePath'
    | 'createFile'
    | 'createDir'
    | 'createDirNoClobber'
    | 'renameNoClobber'
    | 'copy'
    | 'search'
  > & {
    /** `beforeWrite` runs with the authorized path just before the write, under a guarded save's lock. */
    writeFileWithDiskPrecondition(
      filePath: string,
      content: string,
      precondition: FileWriteDiskPrecondition | undefined,
      beforeWrite?: (authorizedPath: string) => Promise<void>
    ): Promise<FileWriteResult>
  }

/** Never creates the file: a slice that lands after the upload's cleanup must not bring it back. */
async function writeExistingFileAt(path: string, content: Buffer, offset: number): Promise<void> {
  // Write-only, because a kept source mode may leave the owner unable to read.
  const handle = await open(path, constants.O_WRONLY)
  try {
    let written = 0
    while (written < content.byteLength) {
      const { bytesWritten } = await handle.write(
        content,
        written,
        content.byteLength - written,
        offset + written
      )
      written += bytesWritten
    }
  } finally {
    await handle.close()
  }
}

/** Build per call so path authorization uses the current store. */
export function createLocalFilesystemProvider(
  options: LocalFilesystemProviderOptions
): LocalFilesystemProvider {
  const { resolveAuthorizedPath } = options
  // Authorized in the caller's spelling; a UNC drive-mount path is opened by its drive path.
  const authorize = async (path: string) =>
    windowsFsPath(await resolveAuthorizedPath(path, options.requireStore()))
  // Rename/delete act on the link itself; a copy destination is a new entry, never followed.
  const authorizeLink = async (path: string) =>
    windowsFsPath(
      await resolveAuthorizedPath(path, options.requireStore(), { preserveSymlink: true })
    )
  const writeBase64 = async (
    filePath: string,
    contentBase64: string,
    position: boolean | number,
    createMode?: number
  ) => {
    const content = Buffer.from(contentBase64, 'base64')
    const authorizedPath = await authorize(filePath)
    if (typeof position === 'number') {
      await writeExistingFileAt(authorizedPath, content, position)
      return
    }
    await mkdir(dirname(authorizedPath), { recursive: true })
    if (position) {
      await writeFile(authorizedPath, content, { flag: 'a' })
      return
    }
    // An exclusive-open failure leaves the existing file alone; only a partial this call created is removed.
    const mode = createMode === undefined ? undefined : (createMode | 0o200) & 0o777
    const handle = await open(authorizedPath, 'wx', mode)
    try {
      await handle.writeFile(content)
      await handle.close()
    } catch (error) {
      await handle.close().catch(() => undefined)
      await rm(authorizedPath, { force: true }).catch(() => undefined)
      throw error
    }
  }
  const writeTextFile = async (
    filePath: string,
    content: string,
    precondition: FileWriteDiskPrecondition | undefined,
    beforeWrite?: (authorizedPath: string) => Promise<void>
  ): Promise<FileWriteResult> => {
    const authorizedPath = await authorize(filePath)
    try {
      if ((await lstat(authorizedPath)).isDirectory()) {
        throw new Error('Cannot write to a directory')
      }
    } catch (error) {
      if (!isENOENT(error)) {
        throw error
      }
    }
    return writeLocalTextFileWithDiskPrecondition(
      authorizedPath,
      content,
      precondition,
      beforeWrite
    )
  }
  return {
    readDir: async (dirPath, readOptions = {}) => {
      const entries = await readdir(await authorize(dirPath), { withFileTypes: true })
      const store = options.requireStore()
      return classifyFilesystemDirectoryEntries(
        dirPath,
        entries,
        readOptions.followSymlinks ?? store.getSettings().followSymlinkedDirectories ?? false,
        (path) => resolveAuthorizedPath(path, store)
      )
    },
    readDocPreviewFile: readAuthorizedDocPreviewFile,
    readDocPreviewFileChunk: readAuthorizedDocPreviewFileChunk,
    writeFile: async (filePath, content) => {
      await writeTextFile(filePath, content, undefined)
    },
    writeFileWithDiskPrecondition: writeTextFile,
    writeFileBase64: (filePath, contentBase64) => writeBase64(filePath, contentBase64, false),
    writeFileBase64Chunk: writeBase64,
    stat: async (filePath) => {
      const stats = await stat(await authorize(filePath))
      return {
        size: stats.size,
        type: stats.isDirectory() ? 'directory' : 'file',
        mtime: stats.mtimeMs,
        ctimeMs: stats.ctimeMs,
        mode: stats.mode & 0o777
      }
    },
    deletePath: async (targetPath, recursive) => {
      await rm(await authorizeLink(targetPath), { recursive: recursive === true, force: true })
    },
    createFile: async (filePath) => createLocalFile(await authorize(filePath)),
    createDir: async (dirPath) => createLocalDir(await authorize(dirPath)),
    createDirNoClobber: async (dirPath) => {
      const authorizedPath = await authorize(dirPath)
      assertWindowsUsableEntryName(authorizedPath)
      await mkdir(authorizedPath, { recursive: false })
    },
    renameNoClobber: async (oldPath, newPath) => {
      const authorizedOldPath = await authorizeLink(oldPath)
      await renameLocalPathSerializedByDestination(authorizedOldPath, await authorizeLink(newPath))
    },
    copy: async (source, destination) => {
      // Why not authorizeLink: copyFile dereferences its source, so the link's target must be authorized.
      const authorizedSource = await authorize(source)
      const authorizedDestination = await authorizeLink(destination)
      await mkdir(dirname(authorizedDestination), { recursive: true })
      // Callers deconflict names; COPYFILE_EXCL preserves no-clobber if a destination appears meanwhile.
      await copyFile(authorizedSource, authorizedDestination, constants.COPYFILE_EXCL)
    },
    search: async (searchOptions, { signal } = {}) => {
      throwIfSignalAborted(signal)
      const store = options.requireStore()
      const [
        { assertBundledRipgrepRootDistroRunning },
        { resolveBundledRipgrepWslRouting },
        { runBundledRipgrepTextSearch },
        { getLocalGitOptionsForRegisteredWorktree }
      ] = await Promise.all([
        import('../../ripgrep/bundled-ripgrep-wsl-distro-gate'),
        import('../../ripgrep/bundled-ripgrep-wsl-routing'),
        import('../../ripgrep/bundled-ripgrep-text-search'),
        import('../../ipc/worktrees/local-worktree-runtime-options')
      ])
      await assertBundledRipgrepRootDistroRunning(searchOptions.rootPath, store)
      const rootPath = await waitForPromiseWithSignal(
        resolveAuthorizedPath(searchOptions.rootPath, store),
        signal
      )
      throwIfSignalAborted(signal)
      const { wslDistro, wslDistroForOutput } = resolveBundledRipgrepWslRouting(
        rootPath,
        getLocalGitOptionsForRegisteredWorktree(store, searchOptions.rootPath, rootPath).wslDistro
      )
      return runBundledRipgrepTextSearch({
        options: searchOptions,
        rootPath,
        resultRootPath: rootPath,
        wslDistro,
        wslDistroForOutput,
        signal,
        // Request abort owns cancellation; only renderer IPC needs a by-id registry.
        onSpawn: () => () => undefined
      })
    },
    listMarkdownDocuments: async (rootPath) => {
      const store = options.requireStore()
      const [
        { assertBundledRipgrepRootDistroRunning },
        { listMarkdownDocuments },
        { getLocalGitOptionsForRegisteredWorktree }
      ] = await Promise.all([
        import('../../ripgrep/bundled-ripgrep-wsl-distro-gate'),
        import('../../ipc/filesystem/search/markdown-documents'),
        import('../../ipc/worktrees/local-worktree-runtime-options')
      ])
      await assertBundledRipgrepRootDistroRunning(rootPath, store)
      return listMarkdownDocuments(
        rootPath,
        getLocalGitOptionsForRegisteredWorktree(store, rootPath, rootPath)
      )
    }
  }
}
