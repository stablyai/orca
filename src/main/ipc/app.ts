import { dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import type { MarkdownDocument } from '../../shared/file-listing/file-document'
import type { FloatingTerminalCwdRequest } from '../../shared/ui-chrome/ui-chrome-types'
import {
  announceRuntimeRelaunch,
  relaunchApp,
  runBeforeRelaunchCleanup,
  scheduleAppRelaunchExit
} from '../startup/quit/app-relaunch'
import { resolveSenderWindow } from '../window/app-window-routing'
import { isFullTrustUIRenderer } from './ui'
import { routeAppRestartRequest } from './renderer-requests/app-restart-request'
import { quitProcess } from '../startup/quit/process-quit-request'
import type { Store } from '../persistence/loading-store/store'
import { destroySystemTray, inspectSystemTrayForQA } from '../tray/system-tray'
import { registerRendererShutdownCheckpointHandler } from './renderer-shutdown-checkpoint'
import type { RendererShutdownCheckpointService } from '../core-desktop/renderer-shutdown-checkpoint-service'
import { registerNativeAppHandlers } from './native-app-handlers'

type RegisterAppHandlersOptions = {
  rendererCheckpoint: RendererShutdownCheckpointService
  onBeforeRelaunch?: () => void | Promise<void>
  onRelaunchCommitted?: () => void
  /** Only for app:relaunch, whose app.exit(0) is committed and skips will-quit. */
  onBeforeRelaunchExit?: () => void | Promise<void>
  /** Ordinary user quit, the same path as the app menu and tray Quit. */
  onQuit?: () => void
}

async function pickFloatingMarkdownDocument(
  event: IpcMainInvokeEvent
): Promise<MarkdownDocument | null> {
  const [
    { ensureDefaultFloatingWorkspacePath },
    { isMarkdownDocumentName, markdownDocumentFromFilePath }
  ] = await Promise.all([
    import('../workspaces/paths/floating-workspace-directory'),
    import('../../shared/file-listing/markdown-document-paths')
  ])
  const cwd = await ensureDefaultFloatingWorkspacePath()
  const options = {
    defaultPath: cwd,
    properties: ['openFile'],
    filters: [{ name: 'Markdown', extensions: ['md', 'mdx', 'markdown'] }]
  } satisfies Electron.OpenDialogOptions
  const parentWindow = resolveSenderWindow(event.sender)
  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  const filePath = result.filePaths[0]
  if (!isMarkdownDocumentName(filePath)) {
    throw new Error('Selected file is not a markdown document.')
  }
  return markdownDocumentFromFilePath(cwd, filePath, { outsideRootRelativePath: 'basename' })
}

async function pickFloatingWorkspaceDirectory(
  event: IpcMainInvokeEvent,
  store: Store
): Promise<string | null> {
  const parentWindow = resolveSenderWindow(event.sender)
  const options = {
    // Creation belongs to explicit file actions; this picker selects existing directories.
    properties: ['openDirectory']
  } satisfies Electron.OpenDialogOptions
  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  const selectedDir = result.filePaths[0]
  // Only picker-approved paths may become the floating terminal cwd.
  const { trustFloatingWorkspaceDirectory } =
    await import('../workspaces/paths/floating-workspace-directory')
  await trustFloatingWorkspaceDirectory(store, selectedDir)
  return selectedDir
}

export function registerAppHandlers(store: Store, options: RegisterAppHandlersOptions): void {
  registerNativeAppHandlers(store, {
    onBeforeRelaunch: options.onBeforeRelaunch,
    onQuit: options.onQuit
  })
  if (process.env.ORCA_E2E_MENU_BAR === '1' && process.env.ORCA_E2E_USER_DATA_DIR) {
    ipcMain.handle('e2e:menuBar', (event, command: unknown) => {
      if (
        !isFullTrustUIRenderer(event.sender) ||
        !command ||
        typeof command !== 'object' ||
        !('operation' in command)
      ) {
        throw new Error('Menu bar QA request unavailable')
      }
      if (command.operation === 'inspect' || command.operation === 'tracking') {
        return inspectSystemTrayForQA({ operation: command.operation })
      }
      if (
        command.operation === 'invoke' &&
        'action' in command &&
        (command.action === 'open' ||
          command.action === 'settings' ||
          command.action === 'updates' ||
          command.action === 'quit-completely' ||
          command.action === 'quit')
      ) {
        return inspectSystemTrayForQA({ operation: 'invoke', action: command.action })
      }
      throw new Error('Invalid menu bar QA request')
    })
  }
  registerRendererShutdownCheckpointHandler(options.rendererCheckpoint)

  ipcMain.handle('app:relaunch', async () => {
    // Register first: a failure rejects the renderer before cleanup closes anything.
    relaunchApp('renderer-request')
    // Delay teardown so the renderer can paint Restarting after cleanup.
    await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
    await announceRuntimeRelaunch()
    await runBeforeRelaunchCleanup(options.onBeforeRelaunchExit)
    scheduleAppRelaunchExit(store, () => {
      // app.exit skips both quit hooks.
      options.onRelaunchCommitted?.()
      destroySystemTray()
    })
  })

  ipcMain.handle('app:restart', async (event) => {
    if (routeAppRestartRequest(event.sender) === 'handed-to-main-window') {
      return
    }
    relaunchApp('admin-restart')
    await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
    await announceRuntimeRelaunch()
    // Normal quit flushes daemon checkpoints and telemetry.
    setTimeout(quitProcess, 150)
  })

  ipcMain.handle('app:restartAsAdministrator', async () => {
    const { prepareWindowsAdministratorRestart } =
      await import('../startup/quit/windows-administrator-restart')
    relaunchApp('windows-administrator', undefined, prepareWindowsAdministratorRestart())
    await runBeforeRelaunchCleanup(options.onBeforeRelaunch)
    await announceRuntimeRelaunch()
    setTimeout(quitProcess, 150)
  })

  ipcMain.handle(
    'app:getFloatingTerminalCwd',
    async (_event, args?: FloatingTerminalCwdRequest) => {
      const { resolveFloatingTerminalCwd } =
        await import('../workspaces/paths/floating-workspace-directory')
      return resolveFloatingTerminalCwd(store, args)
    }
  )

  ipcMain.handle('app:getFloatingMarkdownDirectory', async () => {
    const { ensureDefaultFloatingWorkspacePath } =
      await import('../workspaces/paths/floating-workspace-directory')
    return ensureDefaultFloatingWorkspacePath()
  })

  ipcMain.handle('app:pickFloatingMarkdownDocument', (event) => pickFloatingMarkdownDocument(event))

  ipcMain.handle('app:pickFloatingWorkspaceDirectory', (event) =>
    pickFloatingWorkspaceDirectory(event, store)
  )
}
