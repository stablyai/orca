import { classifyFilesystemDirectoryEntries } from '../../../filesystem/local-file-io/filesystem-symlink-directory-entries'
import { registerSymlinkReadHandlers } from './filesystem-symlink-read-handlers'
import { markdownDocumentsFromRelativePaths } from '../../../../shared/file-listing/markdown-document-paths'
import {
  capturePathExistence,
  validatePathExistenceBatch,
  type PathExistenceResult
} from '../../../../shared/file-access/path-existence-batch'
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { readdir, stat } from 'node:fs/promises'
import { statWithoutArchiveLock } from '../../../filesystem/asar-transparent-fs'
import type { DirEntry } from '../../../../shared/file-listing/directory-entry'
import type { LocalPathStatRequest, PathStat } from '../../../../shared/file-access/path-stat'
import type { MarkdownDocument } from '../../../../shared/file-listing/file-document'
import { sortDirEntries } from '../../../../shared/file-listing/file-name-sort'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import { resolveRegisteredWorktreePath } from '../../worktrees/removal/registered-worktree-roots-cache'
import type { LocalFileAccess } from '../../../../shared/file-access/local-file-access'
import type { AgentImageSaveArgs } from '../../../../shared/native-chat/input/composer/agent-inline-image-types'
import {
  resolveDesktopAuthorizedPath,
  resolveLocalFileRequestPath,
  resolveLocalListRequestPath
} from '../access/local-file-access-resolution'
import { isPathAbsentError } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { listMarkdownDocuments } from '../search/markdown-documents'
import { getLocalGitOptionsForRegisteredWorktree } from '../../worktrees/local-worktree-runtime-options'
import { recordCrashBreadcrumb } from '../../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { buildReadDirErrorBreadcrumb, type ReadDirThrowSite } from './readdir-error-diagnostics'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { registerFilesystemChunkReadHandler } from './filesystem-chunk-read-handler'
import { grantRemoteFilePreview, readLocalFilePreview } from '../../../media/media-preview-protocol'
import { readPreviewGrantRange } from '../../../media/preview-grant-range-read'
import { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { explainRefusedReadDir } from './refused-read-dir-error'
import {
  assertWslUncPathRunning,
  guardWslUncPathAccess
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { parseRemoteFilePreviewAddress } from '../../../../shared/file-preview/remote-file-preview-address'
import { isCurrentChatAttachment } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-membership'
import { getAgentSessionAttachmentStore } from '../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import {
  readLocalFileContent,
  readLocalLogSnapshot,
  type LocalFileContent
} from '../../../filesystem/local-file-io/filesystem-file-content-inspection'

export function registerFilesystemReadHandlers(
  context: FilesystemHandlerContext,
  ipc: IpcHandleRegistrar = ipcMain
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
            const dirPath = await resolveLocalListRequestPath(args.dirPath, args.access, store)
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
        notebookLimit?: boolean
      }
    ): Promise<LocalFileContent> => {
      if (args.connectionId) {
        throw new SshHostNotServedError(args.connectionId)
      }
      return guardWslUncPathAccess(
        args.filePath,
        async () => {
          if (args.access?.kind === 'chat-image') {
            // A tool image's bytes may still be landing in the store; resolving would miss them.
            await getAgentSessionAttachmentStore()?.whenWritten(args.filePath)
          }
          const filePath = await resolveLocalFileRequestPath(args.filePath, args.access, store)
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
                // Why: the editor picks its view from the requested name, so a link to a
                // notebook under another name opens as raw text and keeps the text limit.
                notebookLimit: args.notebookLimit === true && /\.ipynb$/i.test(args.filePath)
              })
        },
        { wake: args.wakeWslDistro === true }
      )
    }
  )

  ipc.handle(
    'fs:readPreviewRange',
    (event, args: { url: string; offset: number; length: number }) =>
      readPreviewGrantRange(event.sender, String(args?.url), args?.offset, args?.length)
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
        getLocalGitOptionsForRegisteredWorktree(store, args.rootPath, rootPath)
      )
      return rootPath === args.rootPath
        ? documents
        : markdownDocumentsFromRelativePaths(
            args.rootPath,
            documents.map((document) => document.relativePath)
          )
    }
  )

  ipc.handle('fs:stat', async (_event, args: LocalPathStatRequest): Promise<PathStat> => {
    if (args.connectionId) {
      throw new SshHostNotServedError(args.connectionId)
    }
    return guardWslUncPathAccess(
      args.filePath,
      async () => {
        const filePath = await resolveLocalFileRequestPath(args.filePath, args.access, store)
        const identityStat =
          process.platform === 'darwin' && args.includeFileIdentity === true
            ? await stat(filePath, { bigint: true })
            : null
        const stats = identityStat ?? (await statWithoutArchiveLock(windowsFsPath(filePath)))
        const isLocalChatAttachment =
          args.checkLocalChatAttachment === true &&
          args.access?.kind === 'user-file' &&
          stats.isFile() &&
          (await isCurrentChatAttachment(getAgentSessionAttachmentStore()?.rootDir, args.filePath))
        const attachment = isLocalChatAttachment ? { isLocalChatAttachment: true as const } : {}
        if (identityStat) {
          return {
            size: Number(identityStat.size),
            isDirectory: identityStat.isDirectory(),
            mtime: Number(identityStat.mtimeNs) / 1e6,
            ctime: Number(identityStat.ctimeNs) / 1e6,
            ...(identityStat.isFile() && identityStat.ino !== 0n
              ? { fileIdentity: `${identityStat.dev}:${identityStat.ino}` }
              : {}),
            ...attachment
          }
        }
        return {
          size: Number(stats.size),
          isDirectory: stats.isDirectory(),
          mtime: Number(stats.mtimeMs),
          ctime: Number(stats.ctimeMs),
          mode: Number(stats.mode) & 0o777,
          ...attachment
        }
      },
      { wake: args.wakeWslDistro === true }
    )
  })

  // The renderer sends image bytes, never a source path. Main validates the format, limit and destination.
  ipc.handle('fs:saveConvertedImage', async (_event, args: AgentImageSaveArgs) => {
    const { saveConvertedAgentImage } =
      await import('../../../native-chat/image-conversion/converted-agent-image-save')
    return saveConvertedAgentImage(args)
  })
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
