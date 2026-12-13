import type { RepoIconPickResult } from '../../../shared/repository/appearance/repo-icon-pick-failure-copy'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { ShellPathExistence } from '../../../shared/file-access/path-existence-batch'
import type {
  ShellOpenExternalEditorRequest,
  ShellOpenExternalEditorResult,
  ShellOpenFileResult,
  ShellOpenLocalPathResult
} from '../../../shared/shell/opening/shell-open-types'
import type { RuntimeFileOpenPosition } from '../../../shared/file-access/runtime-editor-file-open'
import type {
  ForwardedUrlOpenRequest,
  ForwardedUrlOpenResult
} from '../../../shared/workspace/ports/forwarded-url-open'
import type { InstalledBrowser } from '../../../shared/shell/opening/external-browser-types'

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
  /** Without browserId, main opens the configured default browser. */
  openUrl: (url: string, browserId?: string) => Promise<void>
  /** Desktop only: the installed browsers a link can open in. */
  listBrowsers?: (options?: { forceRefresh?: boolean }) => Promise<InstalledBrowser[]>
  /** Desktop only: opens a forward's local URL, choosing 127.0.0.1 when another app holds [::1]. */
  openForwardedUrl?: (request: ForwardedUrlOpenRequest) => Promise<ForwardedUrlOpenResult>
  openFilePath: (
    path: string,
    ownerHostId: ExecutionHostId,
    location?: RuntimeFileOpenPosition
  ) => Promise<boolean>
  openFileUri: (uri: string, ownerHostId: ExecutionHostId) => Promise<ShellOpenFileResult>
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
