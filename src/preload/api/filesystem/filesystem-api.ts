import type { WatchWorktreeResult } from '../../../shared/file-watch/watch-worktree-result'
import type { PathExistenceResult } from '../../../shared/file-access/path-existence-batch'
import type { PathStat } from '../../../shared/file-access/path-stat'
import type { RuntimeFileReadChunkResult } from '../../../shared/file-content/runtime-file-read'
import type { SearchOptions, SearchResult } from '../../../shared/file-search/code-search-types'
import type { PdfExportResult } from '../../../shared/document-preview/pdf-export-failure-copy'
import type { DirEntry } from '../../../shared/file-listing/directory-entry'
import type {
  FsChangedPayload,
  FsWatchPausedPayload
} from '../../../shared/file-watch/filesystem-change-event'
import type { MarkdownDocument } from '../../../shared/file-listing/file-document'
import type { HostBrowseFsApi } from './host-browse-api'
import type {
  ImportItemResult,
  ResolveDroppedPathsResult
} from '../../../shared/file-import/filesystem-import-result'
import type {
  StagedRuntimeUploadSource as StagedExternalImportSource,
  RuntimeUploadFileStreamRequest
} from '../../../shared/file-import/runtime-upload-staging-contract'
import type { FileWatchApi } from '../../../shared/file-watch/file-watch-types'
import type {
  LocalLogTailChangedPayload,
  LocalLogTailReadArgs,
  LocalLogTailReadResult,
  LocalLogTailWatchArgs
} from '../../../shared/file-content/local-log-tail-types'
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
  CreateVenvResult,
  KernelFrameEvent,
  KernelStartResult,
  PythonEnvironment,
  PythonEnvironments
} from '../../../shared/editor/notebooks/notebook-kernel-types'
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentUploadProgressEvent,
  AgentSessionAttachmentUploadTarget
} from '../../../shared/agent-session/agent-session-attachments'
import type { ConvertedImageDestination } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import type {
  PrepareDroppedPathsRequest,
  PreparedDroppedPaths,
  StoreLocalChatImageResult as LocalChatImageResult
} from '../../../shared/file-import/native-file-drop-preparation'

export type ExportApi = {
  htmlToPdf: (args: { html: string; title: string }) => Promise<PdfExportResult>
}

export type FilesystemApi = {
  fs: HostBrowseFsApi &
    FileWatchApi & {
      getPathForFile?: (file: File) => string
      prepareDroppedPaths: (args: PrepareDroppedPathsRequest) => Promise<PreparedDroppedPaths>
      readFileChunk: (args: {
        filePath: string
        connectionId?: string
        access?: LocalFileAccess
        offset: number
        length: number
        wakeWslDistro?: boolean
      }) => Promise<RuntimeFileReadChunkResult>
      readDir: (args: {
        dirPath: string
        connectionId?: string
        followSymlinks?: boolean
        /** A user act (open or Retry); may start a stopped WSL distro. */
        wakeWslDistro?: boolean
        access?: LocalFileAccess
      }) => Promise<DirEntry[]>
      readFile: (args: {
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
        /** The editor's notebook view: a local .ipynb may read up to the notebook limit. */
        notebookLimit?: boolean
      }) => Promise<LocalFileContent>
      /** A PDF preview's bytes, for the renderer that minted its orca-media URL only. */
      readPreviewRange: (args: {
        url: string
        offset: number
        length: number
      }) => Promise<Uint8Array>
      /** The next read of this preview's file gets a new URL, even when the file looks unchanged. */
      forgetPreviewRevision: (args: { url: string }) => Promise<void>
      grantRuntimeFilePreview: (args: RemoteFilePreviewAddress) => Promise<{
        content: string
        isBinary: true
        mimeType: string
        mediaUrl: string
        isImage?: true
        size?: number
      } | null>
      readLocalLogTail: (args: LocalLogTailReadArgs) => Promise<LocalLogTailReadResult>
      startLocalLogTail: (args: LocalLogTailWatchArgs) => Promise<void>
      stopLocalLogTail: (args: { subscriptionId: string }) => Promise<void>
      onLocalLogTailChanged: (callback: (payload: LocalLogTailChangedPayload) => void) => () => void
      downloadFile: (args: {
        filePath: string
        connectionId: string
      }) => Promise<{ canceled: true } | { canceled: false; destinationPath: string }>
      saveDownloadedFile: (args: {
        suggestedName: string
        content: string
        encoding: 'utf8' | 'base64'
      }) => Promise<{ canceled: true } | { canceled: false; destinationPath: string }>
      startDownloadedFile: (args: {
        suggestedName: string
      }) => Promise<
        { canceled: true } | { canceled: false; transferId: string; destinationPath: string }
      >
      appendDownloadedFileChunk: (args: {
        transferId: string
        contentBase64: string
      }) => Promise<{ ok: true }>
      finishDownloadedFile: (args: {
        transferId: string
      }) => Promise<{ canceled: false; destinationPath: string }>
      cancelDownloadedFile: (args: { transferId: string }) => Promise<{ ok: true }>
      listMarkdownDocuments: (args: {
        rootPath: string
        connectionId?: string
      }) => Promise<MarkdownDocument[]>
      writeFile: (
        args: {
          filePath: string
          content: string
          connectionId?: string
          access?: LocalFileAccess
          diskPrecondition?: FileWriteDiskPrecondition
        } & SshMutationExpectation
      ) => Promise<FileWriteResult>
      /** Atomic replacement of a binary file; absent where only text saves are served. */
      writeFileBytes?: (
        args: {
          filePath: string
          bytes: Uint8Array
          connectionId?: string
          access?: LocalFileAccess
          diskPrecondition: FileBytesWritePrecondition
        } & SshMutationExpectation
      ) => Promise<FileWriteResult>
      createFile: (
        args: {
          filePath: string
          connectionId?: string
        } & SshMutationExpectation
      ) => Promise<void>
      createDir: (
        args: {
          dirPath: string
          connectionId?: string
          followSymlinks?: boolean
        } & SshMutationExpectation
      ) => Promise<void>
      rename: (
        args: {
          oldPath: string
          newPath: string
          connectionId?: string
          access?: LocalFileAccess
        } & SshMutationExpectation
      ) => Promise<LocalFileRenameResult>
      copy: (
        args: {
          sourcePath: string
          destinationPath: string
          connectionId?: string
        } & SshMutationExpectation
      ) => Promise<void>
      deletePath: (
        args: {
          targetPath: string
          connectionId?: string
          recursive?: boolean
          permanent?: boolean
        } & SshMutationExpectation
      ) => Promise<void>
      stat: (args: {
        filePath: string
        connectionId?: string
        access?: LocalFileAccess
        wakeWslDistro?: boolean
        includeFileIdentity?: boolean
      }) => Promise<PathStat & { fileIdentity?: string }>
      storeLocalChatImage: (filePath: string, remainingMs: number) => Promise<LocalChatImageResult>
      /** Saves a JPEG converted from an attached HEIC/HEIF/TIFF where its chat keeps attachments. */
      saveConvertedImage: (args: {
        name: string
        bytes: Uint8Array
        destination: ConvertedImageDestination
      }) => Promise<string>
      /** Removes temp copies once their upload or staging settled. */
      discardConvertedImages: (paths: string[]) => Promise<void>
      /** Local only: whether the symlinked folder at `path`, below `rootPath`, is small enough for its own recursive watch. `onlyIfRepointed` keeps the last answer for an unchanged target. */
      canWatchLinkedFolder: (args: {
        rootPath: string
        path: string
        onlyIfRepointed?: boolean
      }) => Promise<boolean>
      /** Local only: the first or deepest symlink below `rootPath` on the way to `path`, or null (the root watch can't see past one). */
      findSymlinkBelowRoot: (args: {
        rootPath: string
        path: string
        which: 'first' | 'deepest'
      }) => Promise<string | null>
      /** Local only, per file: where a symlinked file below `rootPath` points when its target is inside the root, in the root's spelling; else null. */
      resolveSymlinkedFiles: (args: {
        rootPath: string
        filePaths: string[]
      }) => Promise<(string | null)[]>
      pathsExist?: (args: {
        filePaths: string[]
        connectionId?: string
      }) => Promise<PathExistenceResult[]>
      pathExists: (args: {
        filePath: string
        connectionId?: string
        access?: LocalFileAccess
      }) => Promise<boolean>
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
      }) => Promise<string[]>
      cancelListFiles: (args: { requestToken: string }) => Promise<void>
      cancelSearch: (args: { requestToken: string }) => Promise<void>
      search: (
        args: SearchOptions & { connectionId?: string; requestToken?: string }
      ) => Promise<SearchResult>
      importExternalPaths: (
        args: {
          sourcePaths: string[]
          destDir: string
          connectionId?: string
          ensureDir?: boolean
          access?: LocalFileAccess
        } & SshMutationExpectation
      ) => Promise<{ results: ImportItemResult[] }>
      stageExternalPathsForRuntimeUpload: (args: {
        sourcePaths: string[]
        nameExtensionlessImages?: boolean
      }) => Promise<{ sources: StagedExternalImportSource[] }>
      uploadExternalFileToRuntime: (
        args: RuntimeUploadFileStreamRequest
      ) => Promise<{ byteLength: number }>
      resolveDroppedPathsForAgent: (
        args: {
          paths: string[]
          worktreePath: string
          connectionId?: string
        } & SshMutationExpectation
      ) => Promise<ResolveDroppedPathsResult>
      /** Uploads client-local files to the paired server owning the chat. */
      uploadPathsToAgentSessionAttachments: (
        args: AgentSessionAttachmentUploadTarget & { paths: string[]; requestId?: string }
      ) => Promise<AgentSessionAttachmentPathUploadResult>
      abortAgentSessionAttachmentUpload: (args: { requestId: string }) => Promise<void>
      onAgentSessionAttachmentUploadProgress: (
        callback: (payload: AgentSessionAttachmentUploadProgressEvent) => void
      ) => () => void
      /** Local roots resolve with the outcome; remote roots resolve undefined. */
      watchWorktree: (args: {
        worktreePath: string
        connectionId?: string
      }) => Promise<WatchWorktreeResult | undefined>
      /** With `handOver`, a local root resolves with the events queued for this window that it would otherwise miss. */
      unwatchWorktree: (args: {
        worktreePath: string
        connectionId?: string
        handOver?: boolean
      }) => Promise<FsChangedPayload | undefined>
      onFsChanged: (callback: (payload: FsChangedPayload) => void) => () => void
      /** Local watch roots whose auto-reload paused or resumed; main pushes only on change. */
      onWatchPaused: (callback: (payload: FsWatchPausedPayload) => void) => () => void
    }
  notebook: {
    listPythonEnvironments: (args: {
      filePath: string
      rootPath: string | null
      /** False until the notebook is trusted: workspace envs are then listed without running them. */
      runWorkspaceInterpreters: boolean
    }) => Promise<PythonEnvironments>
    describePython: (args: { path: string }) => Promise<PythonEnvironment | null>
    startKernel: (args: {
      kernelId: string
      filePath: string
      python: string
    }) => Promise<KernelStartResult>
    installIpykernel: (args: { python: string }) => Promise<{ ok: boolean; detail: string }>
    createVenv: (args: {
      filePath: string
      rootPath: string | null
      python: string
    }) => Promise<CreateVenvResult>
    execute: (args: { kernelId: string; code: string }) => Promise<void>
    interrupt: (args: { kernelId: string }) => Promise<void>
    shutdownKernel: (args: { kernelId: string }) => Promise<void>
    onKernelFrame: (callback: (event: KernelFrameEvent) => void) => () => void
    /** Fires in desktop backend mode when the backend disconnects and running kernels are lost. */
    onBackendDisconnected?: (callback: () => void) => () => void
  }
  export: ExportApi
}
