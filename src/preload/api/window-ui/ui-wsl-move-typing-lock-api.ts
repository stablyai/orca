import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import {
  WSL_MOVE_TYPING_LOCK_CHANNEL,
  WSL_MOVE_TYPING_LOCK_RESPONSE_CHANNEL,
  type WslMoveTypingLockRequest,
  type WslMoveTypingLockResponse
} from '../../../shared/wsl-move/wsl-move-typing-lock'

export type WslMoveTypingLockUiApi = {
  onWslMoveTypingLock?: (callback: (request: WslMoveTypingLockRequest) => void) => () => void
  respondWslMoveTypingLock?: (response: WslMoveTypingLockResponse) => void
}

export const wslMoveTypingLockUiApi = {
  onWslMoveTypingLock: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, request: WslMoveTypingLockRequest) =>
      callback(request)
    return subscribeToIpc(WSL_MOVE_TYPING_LOCK_CHANNEL, listener)
  },
  respondWslMoveTypingLock: (response) =>
    ipcRenderer.send(WSL_MOVE_TYPING_LOCK_RESPONSE_CHANNEL, response)
} satisfies WslMoveTypingLockUiApi
