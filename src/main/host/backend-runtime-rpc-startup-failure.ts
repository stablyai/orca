import { mainProcessState } from '../startup/main-process-state'
import { mainWindow, onAppWindowsChanged } from '../window/app-window-registry'
import { showRuntimeRpcStartupFailureDialog } from './electron-runtime-rpc-startup-failure-dialog'

let reported = false

export function reportBackendRuntimeRpcStartFailure(failure: {
  message: string
  code: string | null
}): void {
  if (reported || mainProcessState.isQuitting) {
    return
  }
  reported = true
  const present = (): boolean => {
    const window = mainWindow()
    if (!window) {
      return false
    }
    const error = Object.assign(new Error(failure.message), { code: failure.code })
    void mainProcessState.mainProcessI18nReady.then(() =>
      showRuntimeRpcStartupFailureDialog(window, error)
    )
    return true
  }
  if (!present()) {
    const unsubscribe = onAppWindowsChanged(() => {
      if (present()) {
        unsubscribe()
      }
    })
  }
}
