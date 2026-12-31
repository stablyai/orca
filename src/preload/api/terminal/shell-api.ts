import type { RepoIconPickResult } from '../../../shared/repository/appearance/repo-icon-pick-failure-copy'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { ShellPathExistence } from '../../../shared/file-access/path-existence-batch'
import type {
  ShellOpenExternalEditorRequest,
  ShellOpenExternalEditorResult,
  ShellOpenFileResult,
  ShellOpenLocalPathResult,
  ShellOpenRemoteMappedLocalRequest,
  ShellOpenRemoteMappedLocalResult
} from '../../../shared/shell/opening/shell-open-types'
import type { RuntimeFileOpenPosition } from '../../../shared/file-access/runtime-editor-file-open'
import type {
  ForwardedUrlOpenRequest,
  ForwardedUrlOpenResult
} from '../../../shared/workspace/ports/forwarded-url-open'

export type ShellApi = {
  /** Every OS open names the path's owner; main refuses anything not owned by this computer. */
  openPath: (path: string, ownerHostId: ExecutionHostId) => Promise<void>
  openInFileManager: (
    path: string,
    ownerHostId: ExecutionHostId
  ) => Promise<ShellOpenLocalPathResult>
  openInExternalEditor: (
    request: ShellOpenExternalEditorRequest
  ) => Promise<ShellOpenExternalEditorResult>
  openUrl: (url: string) => Promise<void>
  /** Desktop only: hands a validated mailto: URL to the mail app. */
  openMailto?: (url: string) => Promise<void>
  /** Desktop only: opens a forward's local URL, choosing 127.0.0.1 when another app holds [::1]. */
  openForwardedUrl?: (request: ForwardedUrlOpenRequest) => Promise<ForwardedUrlOpenResult>
  openFilePath: (
    path: string,
    ownerHostId: ExecutionHostId,
    location?: RuntimeFileOpenPosition,
    htmlHash?: string
  ) => Promise<boolean>
  openFileUri: (uri: string, ownerHostId: ExecutionHostId) => Promise<ShellOpenFileResult>
  /** Desktop only: verifies a remote path against saved client-local path mappings and opens/reveals the local copy. */
  openRemoteMappedLocalPath?: (
    request: ShellOpenRemoteMappedLocalRequest
  ) => Promise<ShellOpenRemoteMappedLocalResult>
  pathsExist?: (paths: string[]) => Promise<ShellPathExistence[]>
  /** `wakeWslDistro`: a click, a user act that may start a stopped WSL distro. */
  pathExists: (path: string, options?: { wakeWslDistro?: boolean }) => Promise<boolean>
  confirmUncHostAccess?: (host: string) => Promise<'allow-once' | 'always-allow' | 'cancel'>
  pickAttachment: () => Promise<string | null>
  pickAttachments: () => Promise<string[]>
  pickImage: () => Promise<string | null>
  pickRepoIconImage: () => Promise<RepoIconPickResult>
  pickAudio: () => Promise<string | null>
  pickDirectory: (args: { defaultPath?: string }) => Promise<string | null>
}
