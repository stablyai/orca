import type { WebContents } from 'electron'
import type { CloneProgressUpdate } from '../../../shared/git/clone/clone-progress'

export function emitCloneProgress(
  sender: Pick<WebContents, 'isDestroyed' | 'send'>,
  cloneId: string | undefined,
  update: CloneProgressUpdate
): void {
  if (sender.isDestroyed()) {
    return
  }
  try {
    sender.send('repos:clone-progress', cloneId ? { cloneId, ...update } : update)
  } catch {
    // A renderer can close between the liveness check and send.
  }
}

export function emitCloneProgressFromText(
  sender: Pick<WebContents, 'isDestroyed' | 'send'>,
  text: string,
  cloneId?: string
): void {
  for (const line of text.split(/[\r\n]+/)) {
    const match = line.match(/^([\w\s]+):\s+(\d+)%/)
    if (match) {
      emitCloneProgress(sender, cloneId, {
        phase: match[1].trim(),
        percent: Number.parseInt(match[2], 10)
      })
    }
  }
}
