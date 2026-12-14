import type { BrowserWindow, WebContents } from 'electron'
import {
  parseWorkspaceActivationReplyMessage,
  type WorkspaceActivationReply
} from '../../../shared/window-ownership/workspace-activation-result'

export const WORKSPACE_ACTIVATION_REPLY_TIMEOUT_MS = 10_000

type PendingActivationReply = {
  readonly webContentsId: number
  readonly settle: (reply: WorkspaceActivationReply) => void
}

const pendingReplies = new Map<string, PendingActivationReply>()
let nextRequestNumber = 0

function createRequestId(): string {
  nextRequestNumber += 1
  return `${process.pid}-${Date.now()}-${nextRequestNumber}`
}

export function requestWorkspaceActivationReply(
  window: BrowserWindow,
  send: (requestId: string) => void
): Promise<WorkspaceActivationReply> {
  const requestId = createRequestId()
  const contents = window.webContents
  return new Promise<WorkspaceActivationReply>((resolve) => {
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      window.removeListener('closed', onGone)
      contents.removeListener('destroyed', onGone)
      contents.removeListener('render-process-gone', onGone)
      pendingReplies.delete(requestId)
    }
    const settle = (reply: WorkspaceActivationReply): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(reply)
    }
    const onGone = (): void => settle({ ok: false, reason: 'unavailable' })
    const timer = setTimeout(
      () => settle({ ok: false, reason: 'unavailable' }),
      WORKSPACE_ACTIVATION_REPLY_TIMEOUT_MS
    )
    timer.unref?.()
    pendingReplies.set(requestId, { webContentsId: contents.id, settle })
    window.once('closed', onGone)
    contents.once('destroyed', onGone)
    contents.once('render-process-gone', onGone)
    try {
      send(requestId)
    } catch {
      settle({ ok: false, reason: 'unavailable' })
    }
  })
}

export function settleWorkspaceActivationReply(
  sender: Pick<WebContents, 'id'>,
  raw: unknown
): void {
  const message = parseWorkspaceActivationReplyMessage(raw)
  if (!message) {
    return
  }
  const pending = pendingReplies.get(message.requestId)
  if (!pending || pending.webContentsId !== sender.id) {
    return
  }
  pending.settle(message.result)
}

export function resetWorkspaceActivationRepliesForTests(): void {
  for (const pending of pendingReplies.values()) {
    pending.settle({ ok: false, reason: 'unavailable' })
  }
  pendingReplies.clear()
}
