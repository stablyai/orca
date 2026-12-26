import { dialog, type BrowserWindow } from 'electron'
import {
  createPinnedPortUnavailableDialogOptions,
  createRuntimeRpcStartupFailureDialogOptions,
  type RuntimeRpcStartupFailureDialog
} from '../runtime/rpc/server/runtime-rpc-startup-failure'
import { waitForWindowToShow } from '../window/visibility/wait-for-window-to-show'

export function showRuntimeRpcStartupFailureDialog(
  parentWindow: BrowserWindow,
  error: unknown
): Promise<void> {
  return showStartupFailureDialog(parentWindow, createRuntimeRpcStartupFailureDialogOptions(error))
}

export function showPinnedPortUnavailableDialog(
  parentWindow: BrowserWindow,
  port: number
): Promise<void> {
  return showStartupFailureDialog(parentWindow, createPinnedPortUnavailableDialogOptions(port))
}

async function showStartupFailureDialog(
  parentWindow: BrowserWindow,
  options: RuntimeRpcStartupFailureDialog
): Promise<void> {
  if (!(await waitForWindowToShow(parentWindow))) {
    return
  }
  try {
    await dialog.showMessageBox(parentWindow, options)
  } catch (dialogError) {
    console.error('[runtime] Failed to show RPC startup failure dialog:', dialogError)
  }
}
