import type { WebContents } from 'electron'

export function emitCloneProgressFromText(
  sender: Pick<WebContents, 'isDestroyed' | 'send'>,
  text: string,
  cloneId?: string
): void {
  for (const line of text.split(/[\r\n]+/)) {
    const match = line.match(/^([\w\s]+):\s+(\d+)%/)
    if (match && !sender.isDestroyed()) {
      try {
        sender.send('repos:clone-progress', {
          ...(cloneId ? { cloneId } : {}),
          phase: match[1].trim(),
          percent: Number.parseInt(match[2], 10)
        })
      } catch {
        // A renderer can close between the liveness check and send.
        return
      }
    }
  }
}
