import { classifyFilesystemDirectoryEntries } from '../../../filesystem/local-file-io/filesystem-symlink-directory-entries'
import { registerSymlinkReadHandlers } from './filesystem-symlink-read-handlers'
import { markdownDocumentsFromRelativePaths } from '../../../../shared/file-listing/markdown-document-paths'
import {
  capturePathExistence,
  validatePathExistenceBatch,
  type PathExistenceResult
} from '../../../../shared/file-access/path-existence-batch'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { readdir, stat } from 'node:fs/promises'
import { statWithoutArchiveLock } from '../../../filesystem/asar-transparent-fs'
import type { DirEntry } from '../../../../shared/file-listing/directory-entry'
import type { PathStat } from '../../../../shared/file-access/path-stat'
import type { MarkdownDocument } from '../../../../shared/file-listing/file-document'
import { sortDirEntries } from '../../../../shared/file-listing/file-name-sort'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { resolveRegisteredWorktreePath } from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import type { LocalFileAccess } from '../../../../shared/file-access/local-file-access'
import type { ConvertedImageDestination } from '../../../../shared/native-chat/input/composer/agent-inline-image-types'
import {
  resolveDesktopAuthorizedPath,
  resolveLocalFileRequestPath,
  resolveLocalListRequestPath
} from '../../../filesystem/access/local-file-access-resolution'
import { isPathAbsentError } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { listMarkdownDocuments } from '../../../filesystem/search/markdown-documents'
import { getLocalMarkdownListingOptionsForRegisteredWorktree } from '../../../workspaces/execution-host/local-worktree-runtime-options'
import { recordCrashBreadcrumb } from '../../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { buildReadDirErrorBreadcrumb, type ReadDirThrowSite } from './readdir-error-diagnostics'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { registerFilesystemChunkReadHandler } from './filesystem-chunk-read-handler'
import { grantRemoteFilePreview, readLocalFilePreview } from '../../../media/media-preview-protocol'
import { readPreviewGrantRange } from '../../../media/preview-grant-range-read'
import { forgetPreviewRevision } from '../../../media/preview-grant-registry'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { explainRefusedReadDir } from './refused-read-dir-error'
import { guardWslFileRead } from './filesystem-guarded-read'
import { readTellingWhenDistroRuns } from './refused-file-read'
import { authorizePastStoppedDistro } from './stopped-distro-unchecked-path'
import {
  assertWslUncPathRunning,
  guardWslUncPathAccess
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { parseRemoteFilePreviewAddress } from '../../../../shared/file-preview/remote-file-preview-address'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  readLocalFileContent,
  readLocalLogSnapshot
} from '../../../filesystem/local-file-io/filesystem-file-content-inspection'
import type { LocalFileContent } from '../../../../shared/file-content/local-file-content'

export function registerFilesystemReadHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar
): void {
  registerFilesystemChunkReadHandler(context, ipc)
  registerSymlinkReadHandlers(context, ipc)
  const { store } = context

  ipc.handle(
    'fs:readDir',
    async (
      _event,
      args: {
        dirPath: string
        connectionId?: string
        followSymlinks?: boolean
        /** A user act (open or Retry); may start a stopped WSL distro. */
        wakeWslDistro?: boolean
        access?: LocalFileAccess
      }
    ): Promise<DirEntry[]> => {
      // Record throw site and redacted path shape because fs:readDir IPC errors otherwise lack context.
      let throwSite: ReadDirThrowSite = 'authorize'
      try {
        if (args.connectionId) {
          throwSite = 'ssh-provider'
          throw new SshHostNotServedError(args.connectionId)
        }
        return await guardWslUncPathAccess(
          args.dirPath,
          async () => {
            const dirPath = await authorizePastStoppedDistro(
              args.dirPath,
              store,
              () => resolveLocalListRequestPath(args.dirPath, args.access, store),
              { userAct: args.wakeWslDistro === true }
            )
            throwSite = 'readdir'
            const entries = await readdir(windowsFsPath(dirPath), { withFileTypes: true })
            const mapped = await classifyFilesystemDirectoryEntries(
              args.dirPath,
              entries,
              args.followSymlinks ?? store.getSettings().followSymlinkedDirectories ?? false,
              (path) => resolveLocalListRequestPath(path, args.access, store)
            )
            return sortDirEntries(mapped)
          },
          { wake: args.wakeWslDistro === true }
        )
      } catch (error: unknown) {
        recordCrashBreadcrumb(
          'fs_readdir_error',
          buildReadDirErrorBreadcrumb({
            dirPath: args.dirPath,
            connectionId: args.connectionId,
            throwSite,
            error
          })
        )
        throw await explainRefusedReadDir(error, args, store)
      }
    }
  )

  ipc.handle(
    'fs:readFile',
    async (
      event,
      args: {
        filePath: string
        connectionId?: string
        includeLocalLogMetadata?: boolean
        access?: LocalFileAccess
        /** A user act (open, expand, Retry); may start a stopped WSL distro. */
        wakeWslDistro?: boolean
        /** A viewer that reads images and PDFs by URL; other readers keep their base64. */
        rangePreview?: boolean
        /** Only the text editor sets this: decode BOM-marked UTF-16, which it refuses to save lossily. */
        decodeUtf16Bom?: boolean
        notebookLimit?: boolean
      }
    ): Promise<LocalFileContent> => {
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      return readTellingWhenDistroRuns(store, () =>
        guardWslUncPathAccess(
          args.filePath,
          async () => {
            if (args.access?.kind === 'chat-image') {
              // A tool image's bytes may still be landing in the store; resolving would miss them.
              await getAgentSessionAttachmentStore()?.whenWritten(args.filePath)
            }
            const filePath = await authorizePastStoppedDistro(
              args.filePath,
              store,
              () => resolveLocalFileRequestPath(args.filePath, args.access, store),
              { userAct: args.wakeWslDistro === true }
            )
            const media = await readLocalFilePreview(event, args, store, {
              documents: args.rangePreview === true
            })
            if (media) {
              return media
            }
            return args.includeLocalLogMetadata === true
              ? readLocalLogSnapshot(filePath)
              : readLocalFileContent(filePath, {
                  imageBySignature: args.access?.kind === 'chat-image',
                  decodeUtf16Bom: args.decodeUtf16Bom === true,
                  // Why: the editor picks its view from the requested name, so a link to a
                  // notebook under another name opens as raw text and keeps the text limit.
                  notebookLimit: args.notebookLimit === true && /\.ipynb$/i.test(args.filePath)
                })
          },
          { wake: args.wakeWslDistro === true }
        )
      )
    }
  )

  ipc.handle(
    'fs:readPreviewRange',
    (event, args: { url: string; offset: number; length: number }) =>
      readPreviewGrantRange(event.sender, String(args?.url), args?.offset, args?.length)
  )

  ipc.handle('fs:forgetPreviewRevision', (event, args: { url: string }) =>
    forgetPreviewRevision(String(args?.url), event.sender.id)
  )

  ipc.handle('fs:grantRuntimeFilePreview', (event, args: unknown) => {
    const remote = parseRemoteFilePreviewAddress(args)
    if (!remote) {
      throw new Error('Invalid preview path')
    }
    return grantRemoteFilePreview(event, remote, store)
  })

  ipc.handle(
    'fs:listMarkdownDocuments',
    async (
      _event,
      args: { rootPath: string; connectionId?: string }
    ): Promise<MarkdownDocument[]> => {
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      await assertWslUncPathRunning(args.rootPath)
      const isFolderRoot = store
        .getFolderWorkspaces?.()
        .some((workspace) => workspace.folderPath === args.rootPath)
      const rootPath = isFolderRoot
        ? await resolveDesktopAuthorizedPath(args.rootPath, store)
        : await resolveRegisteredWorktreePath(args.rootPath, store)
      const documents = await listMarkdownDocuments(
        rootPath,
        getLocalMarkdownListingOptionsForRegisteredWorktree(store, args.rootPath, rootPath)
      )
      return rootPath === args.rootPath
        ? documents
        : markdownDocumentsFromRelativePaths(
            args.rootPath,
            documents.map((document) => document.relativePath)
          )
    }
  )

  ipc.handle(
    'fs:stat',
    async (
      event,
      args: {
        filePath: string
        connectionId?: string
        access?: LocalFileAccess
        wakeWslDistro?: boolean
        includeFileIdentity?: boolean
      }
    ): Promise<PathStat & { fileIdentity?: string }> => {
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      return readTellingWhenDistroRuns(store, () =>
        guardWslFileRead(
          args.filePath,
          (refresh) => resolveLocalFileRequestPath(args.filePath, args.access, store, refresh),
          async (filePath) => {
            if (process.platform === 'darwin' && args.includeFileIdentity === true) {
              const entry = await stat(filePath, { bigint: true })
              return {
                size: Number(entry.size),
                isDirectory: entry.isDirectory(),
                mtime: Number(entry.mtimeNs) / 1e6,
                ctime: Number(entry.ctimeNs) / 1e6,
                ...(entry.isFile() && entry.ino !== 0n
                  ? { fileIdentity: `${entry.dev}:${entry.ino}` }
                  : {})
              }
            }
            const stats = await statWithoutArchiveLock(windowsFsPath(filePath))
            return {
              size: stats.size,
              isDirectory: stats.isDirectory(),
              mtime: stats.mtimeMs,
              ctime: stats.ctimeMs,
              mode: stats.mode & 0o777
            }
          },
          { wake: args.wakeWslDistro === true, sender: event.sender, store }
        )
      )
    }
  )

  // A HEIC/TIFF attachment the renderer converted; main accepts only JPEG bytes under the agent cap.
  ipc.handle(
    'fs:saveConvertedImage',
    async (
      event,
      args: { name: string; bytes: Uint8Array; destination: ConvertedImageDestination }
    ) => {
      const { saveConvertedImageForSender } =
        await import('../../../native-chat/image-conversion/converted-agent-image-save')
      return saveConvertedImageForSender(event.sender, args)
    }
  )
  ipc.handle('fs:discardConvertedImages', async (_event, paths: unknown) => {
    const { discardConvertedAgentImages } =
      await import('../../../native-chat/image-conversion/converted-agent-image-save')
    return discardConvertedAgentImages(paths)
  })

  ipc.handle(
    'fs:pathsExist',
    async (
      _event,
      args: { filePaths: string[]; connectionId?: string }
    ): Promise<PathExistenceResult[]> => {
      validatePathExistenceBatch(args.filePaths)
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      return Promise.all(
        args.filePaths.map((filePath) =>
          capturePathExistence(async () => {
            try {
              await guardWslUncPathAccess(filePath, async () =>
                statWithoutArchiveLock(
                  windowsFsPath(await resolveDesktopAuthorizedPath(filePath, store))
                )
              )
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
  )

  ipc.handle(
    'fs:pathExists',
    async (
      _event,
      args: { filePath: string; connectionId?: string; access?: LocalFileAccess }
    ): Promise<boolean> => {
      try {
        if (args.connectionId) {
          throw new SshHostNotServedError(args.connectionId)
        }
        await guardWslUncPathAccess(args.filePath, async () =>
          statWithoutArchiveLock(
            windowsFsPath(await resolveLocalFileRequestPath(args.filePath, args.access, store))
          )
        )
        return true
      } catch (error) {
        if (isPathAbsentError(error)) {
          return false
        }
        throw error
      }
    }
  )
}
