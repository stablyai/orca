import { decodeBrowserScreencastFrame } from '../../../../shared/browser/screencast/browser-screencast-protocol'
import {
  assertBrowserPasswordAgentMayRead,
  browserPasswordAgentPageBlockCount,
  browserPasswordAgentPageBlocked
} from '../../../browser-passwords/browser-password-agent-page-guard'

// How long after a capture that never landed the gate asks again (a capture can fail).
const CLEAN_FRAME_RETRY_MS = 1000

/**
 * An agent's screencast of a page Orca filled a saved password into: refused to start while the fill
 * blocks the page, and once running, every frame is withheld while one does. Frames are pixels a
 * reply scrub cannot touch, like a screenshot, and a page can draw the value anywhere on them.
 *
 * A frame drawn during a block can arrive after it ends: the frame pacer holds the newest one for a
 * while. So after any block, frames stay withheld until one carries the clean mark of a capture
 * asked for once the block was over (`requestCleanFrame`, which answers with that mark once the
 * capture's frame went out, or with nothing if it failed). Frames the pacer queues after that
 * capture carry its mark too. The capture's own frame reaches the gate before its mark does and is
 * withheld, so the gate then asks for one more, whose frame passes.
 *
 * Returns the check each frame asks, or undefined for a person's viewer, which sees every frame.
 */
export function browserScreencastPasswordGate(
  webContentsId: number,
  agent: boolean | undefined,
  requestCleanFrame: () => Promise<number | null | undefined>
): ((frame: Uint8Array<ArrayBufferLike>) => boolean) | undefined {
  if (agent !== true) {
    return undefined
  }
  assertBrowserPasswordAgentMayRead(webContentsId, '`screencast`')
  let blocksSeen = browserPasswordAgentPageBlockCount(webContentsId)
  // Set after a block: the clean mark a frame must carry to pass, or Infinity until one is given.
  let neededMark: number | null = null
  let askedAt = 0
  // Only the newest ask's answer counts; one still out is not asked again.
  let asks = 0
  let answerPending = false
  // The newest mark a withheld frame carried since the ask.
  let seenMark = Number.NEGATIVE_INFINITY
  const answered = (ask: number, mark: number | null | undefined): void => {
    if (ask !== asks) {
      return
    }
    answerPending = false
    if (mark === null || mark === undefined) {
      return
    }
    neededMark = mark
    if (seenMark >= mark) {
      void requestCleanFrame().catch(() => null)
    }
  }
  const askForCleanFrame = (): void => {
    const ask = ++asks
    askedAt = Date.now()
    neededMark = Number.POSITIVE_INFINITY
    seenMark = Number.NEGATIVE_INFINITY
    answerPending = true
    void requestCleanFrame().then(
      (mark) => answered(ask, mark),
      () => answered(ask, null)
    )
  }
  return (frame) => {
    if (browserPasswordAgentPageBlocked(webContentsId)) {
      return true
    }
    const blocks = browserPasswordAgentPageBlockCount(webContentsId)
    if (blocks !== blocksSeen) {
      blocksSeen = blocks
      askForCleanFrame()
    }
    if (neededMark === null) {
      return false
    }
    const mark = decodeBrowserScreencastFrame(frame)?.metadata.cleanMark
    if (mark !== undefined && mark >= neededMark) {
      neededMark = null
      return false
    }
    if (mark !== undefined) {
      seenMark = Math.max(seenMark, mark)
    }
    if (!answerPending && Date.now() - askedAt >= CLEAN_FRAME_RETRY_MS) {
      askForCleanFrame()
    }
    return true
  }
}
