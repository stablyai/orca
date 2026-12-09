import type { RepoIconPickResult } from '../../../shared/repository/appearance/repo-icon-pick-failure-copy'
import { ipcRenderer } from 'electron'
import type {
  ShellOpenExternalEditorRequest,
  ShellOpenExternalEditorResult,
  ShellOpenFileResult,
  ShellOpenLocalPathResult
} from '../../../shared/shell/opening/shell-open-types'
import type { RuntimeFileOpenPosition } from '../../../shared/file-access/runtime-editor-file-open'
import type {
  InstalledBrowser,
  InstalledBrowserOpenResult
} from '../../../shared/browser/installed-browsers/installed-browser'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { ShellPathExistence } from '../../../shared/file-access/path-existence-batch'
import type { PreloadApi } from '../../api-types'
import type {
  ForwardedUrlOpenRequest,
  ForwardedUrlOpenResult
} from '../../../shared/workspace/ports/forwarded-url-open'

export const shellApi = {
  openPath: (path: string, ownerHostId: ExecutionHostId): Promise<void> =>
    ipcRenderer.invoke('shell:openPath', path, ownerHostId),

  openInFileManager: (
    path: string,
    ownerHostId: ExecutionHostId
  ): Promise<ShellOpenLocalPathResult> =>
    ipcRenderer.invoke('shell:openInFileManager', path, ownerHostId),

  openInExternalEditor: (
    request: ShellOpenExternalEditorRequest
  ): Promise<ShellOpenExternalEditorResult> =>
    ipcRenderer.invoke('shell:openInExternalEditor', request),

  openUrl: (url: string): Promise<void> => ipcRenderer.invoke('shell:openUrl', url),

  listInstalledBrowsers: (): Promise<InstalledBrowser[]> =>
    ipcRenderer.invoke('shell:listInstalledBrowsers'),

  openUrlInInstalledBrowser: (
    browserId: string,
    url: string
  ): Promise<InstalledBrowserOpenResult> =>
    ipcRenderer.invoke('shell:openUrlInInstalledBrowser', browserId, url),

  openForwardedUrl: (request: ForwardedUrlOpenRequest): Promise<ForwardedUrlOpenResult> =>
    ipcRenderer.invoke('shell:openForwardedUrl', request),

  openFilePath: (
    path: string,
    ownerHostId: ExecutionHostId,
    location?: RuntimeFileOpenPosition
  ): Promise<boolean> => ipcRenderer.invoke('shell:openFilePath', path, ownerHostId, location),

  openFileUri: (uri: string, ownerHostId: ExecutionHostId): Promise<ShellOpenFileResult> =>
    ipcRenderer.invoke('shell:openFileUri', uri, ownerHostId),

  pathsExist: (paths: string[]): Promise<ShellPathExistence[]> =>
    ipcRenderer.invoke('shell:pathsExist', paths),
  pathExists: (path: string, options?: { wakeWslDistro?: boolean }): Promise<boolean> =>
    ipcRenderer.invoke('shell:pathExists', path, options),
  confirmUncHostAccess: (host: string): Promise<'allow-once' | 'always-allow' | 'cancel'> =>
    ipcRenderer.invoke('shell:confirmUncHostAccess', host),

  pickAttachment: (): Promise<string | null> => ipcRenderer.invoke('shell:pickAttachment'),

  pickAttachments: (): Promise<string[]> => ipcRenderer.invoke('shell:pickAttachments'),

  pickImage: (): Promise<string | null> => ipcRenderer.invoke('shell:pickImage'),

  pickRepoIconImage: (): Promise<RepoIconPickResult> =>
    ipcRenderer.invoke('shell:pickRepoIconImage'),

  pickAudio: (): Promise<string | null> => ipcRenderer.invoke('shell:pickAudio'),

  pickDirectory: (args: { defaultPath?: string }): Promise<string | null> =>
    ipcRenderer.invoke('shell:pickDirectory', args)
} satisfies PreloadApi['shell']
