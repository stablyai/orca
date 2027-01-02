import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { LocalFileAccess } from '#shared/file-access/local-file-access'

export type RuntimeReadableFileContent = {
  mediaUrl?: string
  /** Bytes behind `mediaUrl`, for viewers that no longer see the content. */
  size?: number
  content: string
  isBinary: boolean
  isImage?: boolean
  mimeType?: string
  fileIdentity?: string
  contentByteLength?: number
  /** Baseline of the full file, including any unfinished line omitted from a log snapshot. */
  diskSignature?: string
  /** The grant that served a host file outside every workspace, renewed or minted by the read. */
  terminalArtifactGrantId?: string
  /** This copy can't be saved where it was read from, such as a file larger than its grant saves. */
  readOnly?: true
}

export type RuntimeFileReadArgs = {
  /** The file owner's transport; never the focused server. */
  target: RuntimeClientTarget
  filePath: string
  relativePath?: string
  worktreeId?: string
  connectionId?: string
  expectedExternalSshTargetId?: string
  includeLocalLogMetadata?: boolean
  /** File access of the local fallback read; remote reads stay root-relative. */
  access?: LocalFileAccess
  /** Host grant for a runtime file outside every workspace (see OpenFile.terminalArtifactGrantId). */
  terminalArtifactGrantId?: string
  /** Pairing that issued the grant; a same-id re-pair must not answer for it. */
  expectedEnvironmentPairingRevision?: number
  /** Runtime instance pinned for this read, so a replacement cannot answer. */
  expectedEnvironmentRuntimeId?: string
  /** Set by readers that render the bytes: page a remote PDF/image too large for one reply. */
  pageOversizedBinary?: boolean
  /** A user act (open, expand, Retry); may start a stopped WSL distro. Local reads only. */
  wakeWslDistro?: boolean
  /** Set only by the text editor: decode BOM-marked UTF-16 text instead of treating it as binary. */
  decodeUtf16Bom?: boolean
  /** The editor's notebook view: a local .ipynb may read past the text limit. Local reads only. */
  notebookLimit?: boolean
}

export type RuntimeFileOperationArgs = {
  /** The worktree owner's transport; never the focused server. */
  target: RuntimeClientTarget
  expectedEnvironmentPairingRevision?: number
  expectedEnvironmentRuntimeId?: string
  worktreeId: string | null | undefined
  worktreePath: string | null | undefined
  connectionId?: string
  expectedExecutionHostId?: 'local' | `ssh:${string}`
  expectedSshTargetId?: string
  expectedSshConnectionGeneration?: number
  expectedExternalSshTargetId?: string
}

export type RuntimeFileDownloadResult =
  | { canceled: true }
  | { canceled: false; destinationPath: string }
