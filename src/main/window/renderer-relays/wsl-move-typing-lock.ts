import { randomUUID } from 'node:crypto'
import type { IpcMainEvent, WebContents } from 'electron'
import {
  WSL_MOVE_TYPING_LOCK_CHANNEL,
  WSL_MOVE_TYPING_LOCK_RESPONSE_CHANNEL,
  type WslMoveTypingLockReason,
  type WslMoveTypingLockRequest,
  type WslMoveTypingLockResponse,
  type WslMoveUnsavedFile,
  type WslMoveWindowSave
} from '#shared/wsl-move/wsl-move-typing-lock'
import {
  addFanoutListener,
  addFanoutListeners,
  type FanoutEventSource
} from '../../runtime/events/event-listener-fanout'

const ANSWER_TIMEOUT_MS = 10_000
const NOTHING_TYPED: WslMoveWindowSave = { saved: true, unsavedFiles: [] }
const NOT_SAVED: WslMoveWindowSave = { saved: false, unsavedFiles: [] }

function send(contents: WebContents, request: WslMoveTypingLockRequest): boolean {
  try {
    contents.send(WSL_MOVE_TYPING_LOCK_CHANNEL, request)
    return true
  } catch {
    return false
  }
}

/** Answers once the window blocks input and has saved, or could not within the time limit. */
export function askWindowToLockTyping(
  replies: FanoutEventSource,
  contents: WebContents,
  reason: WslMoveTypingLockReason
): Promise<WslMoveWindowSave> {
  if (reason !== 'move' && !contents.isDestroyed() && contents.isLoadingMainFrame()) {
    return Promise.resolve(NOT_SAVED)
  }
  return ask(replies, contents, (requestId) => ({ phase: 'lock', requestId, reason }))
}

export async function askWindowForUnsavedFiles(
  replies: FanoutEventSource,
  contents: WebContents,
  reason: WslMoveTypingLockReason
): Promise<WslMoveUnsavedFile[]> {
  return (await ask(replies, contents, (requestId) => ({ phase: 'check', requestId, reason })))
    .unsavedFiles
}

function ask(
  replies: FanoutEventSource,
  contents: WebContents,
  requestOf: (requestId: string) => WslMoveTypingLockRequest
): Promise<WslMoveWindowSave> {
  // A page still loading, or a crashed one, holds no typed text.
  if (contents.isDestroyed() || contents.isCrashed() || contents.isLoadingMainFrame()) {
    return Promise.resolve(NOTHING_TYPED)
  }
  const requestId = randomUUID()
  return new Promise((resolve) => {
    const finish = (save: WslMoveWindowSave): void => {
      clearTimeout(timer)
      for (const release of releases) {
        release()
      }
      resolve(save)
    }
    const timer = setTimeout(() => finish(NOT_SAVED), ANSWER_TIMEOUT_MS)
    const releases = [
      addFanoutListener(
        replies,
        WSL_MOVE_TYPING_LOCK_RESPONSE_CHANNEL,
        (event: IpcMainEvent, response: WslMoveTypingLockResponse) => {
          if (event.sender === contents && response.requestId === requestId) {
            finish(response)
          }
        }
      ),
      addFanoutListeners(contents, ['destroyed', 'render-process-gone'], () =>
        finish(NOTHING_TYPED)
      )
    ]
    if (!send(contents, requestOf(requestId))) {
      finish(NOT_SAVED)
    }
  })
}

export function unlockWindowTyping(contents: WebContents): void {
  if (!contents.isDestroyed()) {
    send(contents, { phase: 'unlock' })
  }
}
