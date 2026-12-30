import { translateMain } from '../../i18n/main-i18n'
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { showSingleFlightOpenDialog } from '../dialogs/single-flight-open-dialog'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname, posix, win32 } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import { escapeLiteralPercent } from '#shared/file-links/file-uri-path'
import type {
  ShellOpenExternalEditorRequest,
  ShellOpenExternalEditorResult,
  ShellOpenFileResult,
  ShellOpenLocalPathResult
} from '#shared/shell/opening/shell-open-types'
import type { RuntimeFileOpenPosition } from '#shared/file-access/runtime-editor-file-open'
import { MAX_REPO_ICON_UPLOAD_BYTES } from '#shared/repository/appearance/repo-icon'
import {
  repoIconPickFailure,
  type RepoIconPickResult
} from '#shared/repository/appearance/repo-icon-pick-failure-copy'
import { approvePickedUncPaths, type ShellCorePort } from './shell-core-port'
import {
  launchExternalEditor,
  resolveExternalEditorLaunchSpec
} from '../../external-editors/external-editor-launch'
import { isWindowsGuiExecutable } from '../../external-editors/windows-gui-executable'
import { openWithXdg } from '../../system-default-open-path'
import { resolveRemoteSshEditorLaunchSpec } from '../../external-editors/remote-ssh-editor-launch'
import { resolveOpenInEditorCommand } from '../../external-editors/open-in-editor-command'
import {
  openInDefaultCodeEditor,
  openPathInDefaultApp
} from '../../external-editors/default-app-location-open'
import { registerForwardedUrlOpenHandler } from './forwarded-url-open-handler'
import { safeMailtoUrl } from './safe-mailto-url'
import { toSshExecutionHostId } from '#shared/execution-host/execution-host'
import {
  isEditorSshHostForOwner,
  listAppRuntimeEnvironments,
  type ListRuntimeEnvironments
} from './shell-editor-ssh-host'
import { localFileUriPath, resolveOwnedPathTarget } from './shell-owned-path-target'
import { inspectLinkedFile } from './linked-file-inspection'
import { registerShellPathExistenceHandlers } from './shell-path-existence-handlers'
import { openInFileManager } from './shell-file-manager-open'
import { registerShellUncConfirmationHandler } from './shell-unc-confirmation-handler'

const REPO_ICON_IMAGE_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png'
}

async function openInExternalEditor(
  core: ShellCorePort,
  request: ShellOpenExternalEditorRequest,
  listRuntimeEnvironments: ListRuntimeEnvironments
): Promise<ShellOpenExternalEditorResult> {
  const command = resolveOpenInEditorCommand(request, core.getOpenInApplications())
  if (command === null) {
    return { ok: false, reason: 'launch-failed' }
  }
  const connectionId = request.connectionId?.trim()
  if (connectionId) {
    const sshTarget = await core.getSshTarget(connectionId)
    if (!sshTarget) {
      return request.ownerHostId === toSshExecutionHostId(connectionId)
        ? { ok: false, reason: 'ssh-target-not-found' }
        : { ok: false, reason: 'remote-runtime-unsupported' }
    }
    if (!(await isEditorSshHostForOwner(sshTarget, request.ownerHostId, listRuntimeEnvironments))) {
      return { ok: false, reason: 'remote-runtime-unsupported' }
    }
    if (sshTarget.owner?.type === 'on-demand-runtime') {
      return { ok: false, reason: 'remote-runtime-unsupported' }
    }
    if (!posix.isAbsolute(request.path) && !win32.isAbsolute(request.path)) {
      return { ok: false, reason: 'not-absolute' }
    }
    const remoteLaunch = await resolveRemoteSshEditorLaunchSpec(command, request.path, sshTarget, {
      targetIsDirectory: request.isDirectory
    })
    if (!remoteLaunch.ok) {
      return remoteLaunch
    }
    try {
      await launchExternalEditor(remoteLaunch.launchSpec)
      return { ok: true }
    } catch {
      return { ok: false, reason: 'launch-failed' }
    }
  }

  const target = await resolveOwnedPathTarget(request.path, request.ownerHostId, core)
  if (!target.ok) {
    return target
  }
  try {
    // VS Code and Cursor derive --remote wsl+<distro> from UNC paths.
    const { path, sharePath: wslSharePath, isDirectory: targetIsDirectory } = target
    await launchExternalEditor(
      resolveExternalEditorLaunchSpec(command, path, { wslSharePath, targetIsDirectory })
    )
    return { ok: true }
  } catch {
    return { ok: false, reason: 'launch-failed' }
  }
}

async function openHtmlFragmentInSystemBrowser(url: URL): Promise<boolean> {
  // Electron's Linux openExternal resolves even when xdg-open exits with an error.
  if (process.platform === 'linux') {
    return (await openWithXdg(url)) === ''
  }
  if (process.platform !== 'win32') {
    await shell.openExternal(url.href)
    return true
  }
  // Windows shell.openExternal converts file URLs to filesystem paths and loses their hash.
  const { path: browser } = await app.getApplicationInfoForProtocol('https://')
  if (
    !/^[a-z]:[\\/]/i.test(browser) ||
    win32.normalize(browser).toLowerCase() === win32.normalize(process.execPath).toLowerCase() ||
    !(await isWindowsGuiExecutable(browser))
  ) {
    return false
  }
  // Use the user-selected browser's GUI executable directly, with a single URL argument.
  await launchExternalEditor({
    kind: 'executable',
    spawnCmd: browser,
    spawnArgs: [url.href],
    hideWindowsConsole: false
  })
  return true
}

/**
 * Open a linked file with the OS default app unless that would run it. Launchable binaries and
 * bundles are revealed; launchable text (scripts) opens only in a known editor and is
 * otherwise revealed, or with `textInEditor` left to the caller to show in Orca. Main decides; the
 * renderer only learns the outcome.
 */
async function openWithSystemDefault(
  core: ShellCorePort,
  pathValue: string,
  ownerHostId: unknown,
  textInEditor: boolean,
  location?: RuntimeFileOpenPosition,
  htmlHash?: unknown
): Promise<ShellOpenFileResult> {
  // Why owned resolution: a WSL host's file opens in place, through its share or its Windows drive.
  const target = await resolveOwnedPathTarget(pathValue, ownerHostId, core)
  if (!target.ok) {
    return 'failed'
  }
  try {
    const action = await inspectLinkedFile(target.path)
    if (action === 'view-as-text') {
      if (textInEditor) {
        return 'open-in-editor'
      }
      if (await openInDefaultCodeEditor(target.path, location)) {
        return 'opened'
      }
    }
    if (action !== 'open') {
      return (await openInFileManager(core, pathValue, ownerHostId)).ok ? 'revealed' : 'failed'
    }
    if (htmlHash !== undefined) {
      if (
        typeof htmlHash !== 'string' ||
        !htmlHash.startsWith('#') ||
        target.isDirectory ||
        !isHtmlFilePath(target.path) ||
        /\p{Cc}/u.test(decodeURIComponent(escapeLiteralPercent(htmlHash)))
      ) {
        return 'failed'
      }
      // The inspected path stays a filesystem path until the OS browser handoff.
      const url = pathToFileURL(target.path)
      url.hash = htmlHash
      return (await openHtmlFragmentInSystemBrowser(url)) ? 'opened' : 'failed'
    }
    const errorMessage = await openPathInDefaultApp(target.path, location)
    return errorMessage.length === 0 ? 'opened' : 'failed'
  } catch {
    return 'failed'
  }
}

export function registerShellHandlers(
  core: ShellCorePort,
  listRuntimeEnvironments: ListRuntimeEnvironments = listAppRuntimeEnvironments,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'shell:openPath',
    async (_event, path: string, ownerHostId: unknown): Promise<void> => {
      // Preserve the legacy fire-and-forget contract while applying the common path validation.
      void (await openInFileManager(core, path, ownerHostId))
    }
  )

  ipc.handle(
    'shell:openInFileManager',
    (_event, path: string, ownerHostId: unknown): Promise<ShellOpenLocalPathResult> =>
      openInFileManager(core, path, ownerHostId)
  )

  ipc.handle(
    'shell:openInExternalEditor',
    (_event, request: ShellOpenExternalEditorRequest): Promise<ShellOpenExternalEditorResult> =>
      openInExternalEditor(core, request, listRuntimeEnvironments)
  )

  registerForwardedUrlOpenHandler(ipc)

  ipc.handle('shell:openUrl', (_event, rawUrl: string) => {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      return
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return
    }

    return shell.openExternal(parsed.toString())
  })

  ipc.handle('shell:openMailto', (_event, rawUrl: string) => {
    const url = safeMailtoUrl(rawUrl)
    return url ? shell.openExternal(url) : undefined
  })

  ipc.handle(
    'shell:openFilePath',
    async (
      _event,
      filePath: string,
      ownerHostId: unknown,
      location?: RuntimeFileOpenPosition,
      htmlHash?: unknown
    ): Promise<boolean> =>
      (await openWithSystemDefault(core, filePath, ownerHostId, false, location, htmlHash)) !==
      'failed'
  )

  ipc.handle(
    'shell:openFileUri',
    async (_event, rawUri: string, ownerHostId: unknown): Promise<ShellOpenFileResult> => {
      const filePath = localFileUriPath(rawUri)
      // Callers of this channel show `open-in-editor` results in an Orca editor tab.
      return filePath === null ? 'failed' : openWithSystemDefault(core, filePath, ownerHostId, true)
    }
  )

  registerShellPathExistenceHandlers(ipc, core)
  registerShellUncConfirmationHandler(core, ipc)

  const showOpenDialog = (
    options: Electron.OpenDialogOptions,
    event: Electron.IpcMainInvokeEvent
  ) =>
    showSingleFlightOpenDialog(options, BrowserWindow.fromWebContents(event.sender), (paths) =>
      approvePickedUncPaths(paths, core)
    )

  ipc.handle(
    'shell:pickDirectory',
    async (event, args: { defaultPath?: string }): Promise<string | null> => {
      const result = await showOpenDialog(
        {
          defaultPath: args.defaultPath,
          // macOS creation-enabled pickers can create typed prefixes; this picker grants existing folders only.
          properties: ['openDirectory']
        },
        event
      )
      return result.canceled ? null : (result.filePaths[0] ?? null)
    }
  )

  // Native dialogs avoid Electron prompt/file-input reliability issues.
  ipc.handle('shell:pickAttachment', async (event): Promise<string | null> => {
    const result = await showOpenDialog({ properties: ['openFile'] }, event)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  // Keep single-file callers, including interpreter selection, on pickAttachment.
  ipc.handle('shell:pickAttachments', async (event): Promise<string[]> => {
    const result = await showOpenDialog({ properties: ['openFile', 'multiSelections'] }, event)
    return result.canceled ? [] : result.filePaths
  })

  ipc.handle('shell:pickImage', async (event): Promise<string | null> => {
    const result = await showOpenDialog(
      {
        properties: ['openFile'],
        filters: [
          {
            name: translateMain('native.dialog.images', 'Images'),
            extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']
          }
        ]
      },
      event
    )
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0]
  })

  ipc.handle('shell:pickRepoIconImage', async (event): Promise<RepoIconPickResult> => {
    const result = await showOpenDialog(
      {
        properties: ['openFile'],
        filters: [
          {
            name: translateMain('native.dialog.repoIconImages', 'Repo icon images'),
            extensions: ['png']
          }
        ]
      },
      event
    )
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    const filePath = result.filePaths[0]
    const extension = extname(filePath).toLowerCase()
    const mimeType = REPO_ICON_IMAGE_MIME_TYPES[extension]
    if (!mimeType) {
      return repoIconPickFailure('notPng')
    }

    const stats = await stat(filePath)
    if (stats.size > MAX_REPO_ICON_UPLOAD_BYTES) {
      return repoIconPickFailure('tooLarge')
    }

    const buffer = await readFile(filePath)
    return {
      dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
      fileName: basename(filePath)
    }
  })

  ipc.handle('shell:pickAudio', async (event): Promise<string | null> => {
    const result = await showOpenDialog(
      {
        properties: ['openFile'],
        filters: [
          {
            name: translateMain('native.dialog.audio', 'Audio'),
            extensions: ['ogg', 'mp3', 'wav', 'm4a', 'aac', 'flac']
          }
        ]
      },
      event
    )
    if (result.canceled || result.filePaths.length === 0) {
      return null
    }
    return result.filePaths[0]
  })
}
