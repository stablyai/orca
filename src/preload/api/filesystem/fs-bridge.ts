import type { PathExistenceResult } from '../../../shared/file-access/path-existence-batch'
import type { DirEntry } from '#shared/file-listing/directory-entry'
import type { PathStat } from '../../../shared/file-access/path-stat'
import { ipcRenderer, webUtils } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  PrepareDroppedPathsRequest,
  PreparedDroppedPaths
} from '../../../shared/file-import/native-file-drop-preparation'
import type { SshMutationExpectation } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { LocalFileContent } from '../../../shared/file-content/local-file-content'
import type { LocalFileAccess } from '../../../shared/file-access/local-file-access'
import type { RemoteFilePreviewAddress } from '../../../shared/file-preview/remote-file-preview-address'
import type { FileBytesWritePrecondition } from '../../../shared/file-write/file-bytes-write'
import type {
  FileWriteDiskPrecondition,
  FileWriteResult,
  LocalFileRenameResult
} from '../../../shared/file-write/file-write-disk-precondition'
import type {
  RuntimeUploadFileStreamRequest,
  StagedRuntimeUploadSource as StagedExternalImportSource
} from '../../../shared/file-import/runtime-upload-staging-contract'
import type { AgentSessionAttachmentUploadProgressEvent } from '../../../shared/agent-session/agent-session-attachments'
import type { SearchResult } from '../../../shared/file-search/code-search-types'
import type {
  FsChangedPayload,
  FsWatchPausedPayload
} from '../../../shared/file-watch/filesystem-change-event'
import type {
  ImportItemResult,
  ResolveDroppedPathsResult
} from '../../../shared/file-import/filesystem-import-result'
import type { FileChangedPayload } from '../../../shared/file-watch/file-watch-types'
import type {
  LocalLogTailChangedPayload,
  LocalLogTailReadArgs,
  LocalLogTailReadResult,
  LocalLogTailWatchArgs
} from '../../../shared/file-content/local-log-tail-types'
import type { PreloadApi } from '../../api-types'
import { fsUploadTransferApi } from './fs-upload-transfer-bridge'

export const fsApi = {
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  prepareDroppedPaths: (args: PrepareDroppedPathsRequest): Promise<PreparedDroppedPaths> =>
    ipcRenderer.invoke('fs:prepareDroppedPaths', args),
  readFileChunk: (args: {
    filePath: string
    connectionId?: string
    access?: LocalFileAccess
    offset: number
    length: number
    wakeWslDistro?: boolean
  }) => ipcRenderer.invoke('fs:readFileChunk', args),
  readDir: (args: {
    dirPath: string
    connectionId?: string
    followSymlinks?: boolean
    wakeWslDistro?: boolean
    access?: LocalFileAccess
  }): Promise<DirEntry[]> => ipcRenderer.invoke('fs:readDir', args),
  readFile: (args: {
    filePath: string
    connectionId?: string
    includeLocalLogMetadata?: boolean
    access?: LocalFileAccess
    wakeWslDistro?: boolean
    rangePreview?: boolean
    decodeUtf16Bom?: boolean
    notebookLimit?: boolean
  }): Promise<LocalFileContent> => ipcRenderer.invoke('fs:readFile', args),
  readPreviewRange: (args: { url: string; offset: number; length: number }): Promise<Uint8Array> =>
    ipcRenderer.invoke('fs:readPreviewRange', args),
  forgetPreviewRevision: (args: { url: string }): Promise<void> =>
    ipcRenderer.invoke('fs:forgetPreviewRevision', args),
  grantRuntimeFilePreview: (
    args: RemoteFilePreviewAddress
  ): Promise<{
    content: string
    isBinary: true
    mimeType: string
    mediaUrl: string
    isImage?: true
    size?: number
  } | null> => ipcRenderer.invoke('fs:grantRuntimeFilePreview', args),
  readLocalLogTail: (args: LocalLogTailReadArgs): Promise<LocalLogTailReadResult> =>
    ipcRenderer.invoke('fs:readLocalLogTail', args),
  startLocalLogTail: (args: LocalLogTailWatchArgs): Promise<void> =>
    ipcRenderer.invoke('fs:startLocalLogTail', args),
  stopLocalLogTail: (args: { subscriptionId: string }): Promise<void> =>
    ipcRenderer.invoke('fs:stopLocalLogTail', args),
  onLocalLogTailChanged: (
    callback: (payload: LocalLogTailChangedPayload) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: LocalLogTailChangedPayload
    ): void => callback(payload)
    return subscribeToIpc('fs:localLogTailChanged', listener)
  },
  downloadFile: (args: {
    filePath: string
    connectionId: string
  }): Promise<{ canceled: true } | { canceled: false; destinationPath: string }> =>
    ipcRenderer.invoke('fs:downloadFile', args),
  saveDownloadedFile: (args: {
    suggestedName: string
    content: string
    encoding: 'utf8' | 'base64'
  }): Promise<{ canceled: true } | { canceled: false; destinationPath: string }> =>
    ipcRenderer.invoke('fs:saveDownloadedFile', args),
  startDownloadedFile: (args: {
    suggestedName: string
  }): Promise<
    { canceled: true } | { canceled: false; transferId: string; destinationPath: string }
  > => ipcRenderer.invoke('fs:startDownloadedFile', args),
  appendDownloadedFileChunk: (args: {
    transferId: string
    contentBase64: string
  }): Promise<{ ok: true }> => ipcRenderer.invoke('fs:appendDownloadedFileChunk', args),
  finishDownloadedFile: (args: {
    transferId: string
  }): Promise<{ canceled: false; destinationPath: string }> =>
    ipcRenderer.invoke('fs:finishDownloadedFile', args),
  cancelDownloadedFile: (args: { transferId: string }): Promise<{ ok: true }> =>
    ipcRenderer.invoke('fs:cancelDownloadedFile', args),
  listMarkdownDocuments: (args: {
    rootPath: string
    connectionId?: string
  }): Promise<{ filePath: string; relativePath: string; basename: string; name: string }[]> =>
    ipcRenderer.invoke('fs:listMarkdownDocuments', args),
  writeFile: (
    args: {
      filePath: string
      content: string
      connectionId?: string
      access?: LocalFileAccess
      diskPrecondition?: FileWriteDiskPrecondition
    } & SshMutationExpectation
  ): Promise<FileWriteResult> => ipcRenderer.invoke('fs:writeFile', args),
  writeFileBytes: (
    args: {
      filePath: string
      bytes: Uint8Array
      connectionId?: string
      access?: LocalFileAccess
      diskPrecondition: FileBytesWritePrecondition
    } & SshMutationExpectation
  ): Promise<FileWriteResult> => ipcRenderer.invoke('fs:writeFileBytes', args),
  createFile: (
    args: { filePath: string; connectionId?: string } & SshMutationExpectation
  ): Promise<void> => ipcRenderer.invoke('fs:createFile', args),
  createDir: (
    args: {
      dirPath: string
      connectionId?: string
      followSymlinks?: boolean
    } & SshMutationExpectation
  ): Promise<void> => ipcRenderer.invoke('fs:createDir', args),
  rename: (
    args: {
      oldPath: string
      newPath: string
      connectionId?: string
      access?: LocalFileAccess
    } & SshMutationExpectation
  ): Promise<LocalFileRenameResult> => ipcRenderer.invoke('fs:rename', args),
  copy: (
    args: {
      sourcePath: string
      destinationPath: string
      connectionId?: string
    } & SshMutationExpectation
  ): Promise<void> => ipcRenderer.invoke('fs:copy', args),
  deletePath: (
    args: {
      targetPath: string
      connectionId?: string
      recursive?: boolean
      permanent?: boolean
    } & SshMutationExpectation
  ): Promise<void> => ipcRenderer.invoke('fs:deletePath', args),
  stat: (args: {
    filePath: string
    connectionId?: string
    access?: LocalFileAccess
    wakeWslDistro?: boolean
  }): Promise<PathStat> => ipcRenderer.invoke('fs:stat', args),
  storeLocalChatImage: (filePath, remainingMs) =>
    ipcRenderer.invoke('fs:storeLocalChatImage', filePath, remainingMs),
  saveConvertedImage: (args: {
    name: string
    bytes: Uint8Array
    destination: 'chat-store' | 'paste-folder' | 'temp'
  }): Promise<string> => ipcRenderer.invoke('fs:saveConvertedImage', args),
  discardConvertedImages: (paths: string[]): Promise<void> =>
    ipcRenderer.invoke('fs:discardConvertedImages', paths),
  canWatchLinkedFolder: (args: {
    rootPath: string
    path: string
    onlyIfRepointed?: boolean
  }): Promise<boolean> => ipcRenderer.invoke('fs:canWatchLinkedFolder', args),
  findSymlinkBelowRoot: (args: {
    rootPath: string
    path: string
    which: 'first' | 'deepest'
  }): Promise<string | null> => ipcRenderer.invoke('fs:findSymlinkBelowRoot', args),
  resolveSymlinkedFiles: (args: {
    rootPath: string
    filePaths: string[]
  }): Promise<(string | null)[]> => ipcRenderer.invoke('fs:resolveSymlinkedFiles', args),
  pathsExist: (args: {
    filePaths: string[]
    connectionId?: string
  }): Promise<PathExistenceResult[]> => ipcRenderer.invoke('fs:pathsExist', args),
  pathExists: (args: {
    filePath: string
    connectionId?: string
    access?: LocalFileAccess
  }): Promise<boolean> => ipcRenderer.invoke('fs:pathExists', args),
  listFiles: (args: {
    rootPath: string
    connectionId?: string
    excludePaths?: string[]
    requestToken?: string
    maxResults?: number
    searchQuery?: string
    candidatePaths?: string[]
    includeIgnored?: boolean
    allowLegacyIncludeIgnored?: boolean
    followSymlinks?: boolean
    nameFilter?: string
  }): Promise<string[]> => ipcRenderer.invoke('fs:listFiles', args),
  cancelListFiles: (args: { requestToken: string }): Promise<void> =>
    ipcRenderer.invoke('fs:cancelListFiles', args),
  cancelSearch: (args: { requestToken: string }): Promise<void> =>
    ipcRenderer.invoke('fs:cancelSearch', args),
  search: (args: {
    requestToken?: string
    query: string
    rootPath: string
    caseSensitive?: boolean
    wholeWord?: boolean
    useRegex?: boolean
    includePattern?: string
    excludePattern?: string
    includeSkipsIgnored?: boolean
    maxResults?: number
    searchLane?: 'sidebar' | 'navigation' | 'quick-open'
    connectionId?: string
  }): Promise<SearchResult> => ipcRenderer.invoke('fs:search', args),
  importExternalPaths: (
    args: {
      sourcePaths: string[]
      destDir: string
      connectionId?: string
      ensureDir?: boolean
      access?: LocalFileAccess
    } & SshMutationExpectation
  ): Promise<{ results: ImportItemResult[] }> => ipcRenderer.invoke('fs:importExternalPaths', args),
  stageExternalPathsForRuntimeUpload: (args: {
    sourcePaths: string[]
    nameExtensionlessImages?: boolean
  }): Promise<{ sources: StagedExternalImportSource[] }> =>
    ipcRenderer.invoke('fs:stageExternalPathsForRuntimeUpload', args),
  uploadExternalFileToRuntime: (
    args: RuntimeUploadFileStreamRequest
  ): Promise<{ byteLength: number }> => ipcRenderer.invoke('fs:uploadExternalFileToRuntime', args),
  ...fsUploadTransferApi,
  resolveDroppedPathsForAgent: (
    args: {
      paths: string[]
      worktreePath: string
      connectionId?: string
    } & SshMutationExpectation
  ): Promise<ResolveDroppedPathsResult> =>
    ipcRenderer.invoke('fs:resolveDroppedPathsForAgent', args),
  uploadPathsToAgentSessionAttachments: (args) =>
    ipcRenderer.invoke('fs:uploadPathsToAgentSessionAttachments', args),
  abortAgentSessionAttachmentUpload: (args) =>
    ipcRenderer.invoke('fs:abortAgentSessionAttachmentUpload', args),
  onAgentSessionAttachmentUploadProgress: (callback) => {
    const listener = (_: Electron.IpcRendererEvent, p: AgentSessionAttachmentUploadProgressEvent) =>
      callback(p)
    return subscribeToIpc('agentSessionAttachment:uploadProgress', listener)
  },
  watchWorktree: (args) => ipcRenderer.invoke('fs:watchWorktree', args),
  unwatchWorktree: (args) => ipcRenderer.invoke('fs:unwatchWorktree', args),
  onFsChanged: (callback) => {
    const listener = (_: Electron.IpcRendererEvent, p: FsChangedPayload) => callback(p)
    return subscribeToIpc('fs:changed', listener)
  },
  watchFile: (args) => ipcRenderer.invoke('fs:watchFile', args),
  unwatchFile: (id) => ipcRenderer.invoke('fs:unwatchFile', id),
  onFileChanged: (callback) => {
    const listener = (_: Electron.IpcRendererEvent, p: FileChangedPayload) => callback(p)
    return subscribeToIpc('fs:fileChanged', listener)
  },
  onWatchPaused: (callback) => {
    const listener = (_: Electron.IpcRendererEvent, p: FsWatchPausedPayload) => callback(p)
    return subscribeToIpc('fs:watchPaused', listener)
  }
} satisfies PreloadApi['fs']
