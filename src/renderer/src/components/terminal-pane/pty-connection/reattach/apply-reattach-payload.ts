import { waitForTerminalReplayWritesParsed } from '@/lib/pane-manager/terminal-replay/replay-guard'
import { paintColdRestore } from './paint-cold-restore'
import {
  paintDaemonSnapshot,
  paintParkedModelSnapshot,
  paintRelayReplay
} from './paint-live-reattach'
import { createPlaceholderImageReplay } from './placeholder-image-restore'
import { fitReattachedPaneToGrid } from './reattach-grid-fit'

import type { ReattachPayloadContext } from './reattach-payload-context'
import type { ReattachPayloadSession } from './reattach-payload-session'

export function createReattachPayloadHandlers(
  session: ReattachPayloadSession,
  ctx: ReattachPayloadContext
): {
  applyReattachPayload: () => Promise<void>
  fitAfterReattachRestore: () => Promise<void>
  restoreImagesAfterPresent: () => Promise<void>
} {
  const { restoreImagesAfterPresent, ...replayText } = createPlaceholderImageReplay(session, {
    ptyId: ctx.ptyId,
    paintedSeq: ctx.connectResult?.snapshot ? undefined : ctx.prefetchedParkModelSnapshot?.seq,
    isCurrent: ctx.isCurrentReattachPayload
  })

  /** Paints the best source the host sent, or null if none. Resolves false once the payload is stale. */
  const paintPayload = (): Promise<boolean> | null => {
    const { connectResult, prefetchedParkModelSnapshot } = ctx
    if (connectResult?.snapshot) {
      return paintDaemonSnapshot(session, ctx, connectResult, connectResult.snapshot, replayText)
    }
    // Only park-reveal prefetches a model; in-place reconnect already carries its replay.
    if (prefetchedParkModelSnapshot) {
      return paintParkedModelSnapshot(session, ctx, prefetchedParkModelSnapshot, replayText)
    }
    if (connectResult?.replay) {
      return paintRelayReplay(session, ctx, connectResult, connectResult.replay, replayText)
    }
    if (connectResult?.coldRestore) {
      return paintColdRestore(session, ctx, connectResult, connectResult.coldRestore)
    }
    return null
  }

  const applyReattachPayload = async (): Promise<void> => {
    if (!ctx.isCurrentReattachPayload()) {
      return
    }
    const painting = paintPayload()
    try {
      if (painting && !(await painting)) {
        return
      }
    } finally {
      // A replaced attach leaves the wake to its successor; otherwise it is over, even if the paint failed.
      if (ctx.isCurrentReattachPayload()) {
        session.wokenFromSleep = false
      }
    }
    if (ctx.shouldApplyStructuralPayload) {
      await waitForTerminalReplayWritesParsed(session.pane.terminal)
      if (!ctx.isCurrentReattachPayload()) {
        return
      }
      ctx.reattachPayloadApplied = true
    }
  }

  const fitAfterReattachRestore = (): Promise<void> => fitReattachedPaneToGrid(session, ctx)

  return { applyReattachPayload, fitAfterReattachRestore, restoreImagesAfterPresent }
}
