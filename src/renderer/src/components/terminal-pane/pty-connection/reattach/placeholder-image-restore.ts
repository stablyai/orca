import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { resolveTerminalInlineImagesEnabled } from '#shared/terminal/images/terminal-inline-images-settings'
import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'
import { splitAtAlternateScreenEntry } from '#shared/terminal/protocol/escape/terminal-alternate-screen-split'
import { terminalHasStoredInlineImages } from '@/lib/pane-manager/terminal-rendering/pane-inline-images'
import { primeTerminalImageAddon } from '@/lib/pane-manager/terminal-rendering/terminal-image-addon-loader'
import { useAppStore } from '@/store/index'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { hasPlaceholderCells, readPlaceholderImageIds } from './placeholder-image-ids'
import type { ReattachPayloadContext } from './reattach-payload-context'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

type ImageReplaySession = Pick<ConnectPanePtySession, 'pane' | 'writeReplayData'>

type NamedPlaceholderImages = {
  /** The text up to the alternate screen's entry; empty when it never enters. */
  normalAnsi: string
  normalIds: number[]
  laterAnsi: string
  /** Repeats ids of the normal text: each screen has its own placements. */
  laterIds: number[]
}

/** Which lost images a replay's placeholder cells name; null when none can be brought back. */
function namePlaceholderImages(
  pane: ManagedPane,
  ptyId: string,
  writes: string[]
): NamedPlaceholderImages | null {
  if (
    !writes.some(hasPlaceholderCells) ||
    isRemoteRuntimePtyId(ptyId) ||
    !resolveTerminalInlineImagesEnabled(useAppStore.getState().settings?.terminalInlineImages) ||
    terminalHasStoredInlineImages(pane.terminal)
  ) {
    return null
  }
  const ansi = writes.join('')
  // Why apart: the addon wipes images added on the alternate screen when a program leaves it.
  const normalAnsi = splitAtAlternateScreenEntry(ansi)?.normalAnsi ?? ''
  const laterAnsi = ansi.slice(normalAnsi.length)
  return {
    normalAnsi,
    normalIds: [...readPlaceholderImageIds(normalAnsi)],
    laterAnsi,
    laterIds: [...readPlaceholderImageIds(laterAnsi)]
  }
}

async function writePlaceholderImages(
  session: ImageReplaySession,
  ctx: ReattachPayloadContext,
  imageIds: number[],
  screen: TerminalBufferKind
): Promise<void> {
  const commands = await window.api.pty
    .getPlaceholderImages(ctx.ptyId, imageIds, screen)
    .catch((): string[] => [])
  if (commands.length > 0) {
    // A reloaded window replays before its image decoder has loaded.
    await primeTerminalImageAddon()
  }
  if (ctx.isCurrentReattachPayload()) {
    commands.forEach((command) => session.writeReplayData(command))
  }
}

/** Paints a replay's text, then the images its cells name, whose decoding would hold the text back. */
export function createPlaceholderImageReplay(
  session: ImageReplaySession,
  ctx: ReattachPayloadContext
): {
  /** A promise only when images must go in first; it resolves false once the payload is stale. */
  writeReplayText: (writes: string[]) => Promise<boolean> | null
  writeEscapeTail: (tail: string) => void
  restoreImagesAfterPresent: () => Promise<void>
} {
  let laterIds: number[] = []
  /** An image write would break the snapshot's open escape, so that waits for them. */
  let heldEscapeTail = ''

  const writeReplayText = (writes: string[]): Promise<boolean> | null => {
    const images = namePlaceholderImages(session.pane, ctx.ptyId, writes)
    laterIds = images?.laterIds ?? []
    if (!images || images.normalIds.length === 0) {
      writes.forEach((write) => session.writeReplayData(write))
      return null
    }
    session.writeReplayData(images.normalAnsi)
    return writePlaceholderImages(session, ctx, images.normalIds, 'normal').then(() => {
      if (!ctx.isCurrentReattachPayload()) {
        return false
      }
      session.writeReplayData(images.laterAnsi)
      return true
    })
  }

  const writeEscapeTail = (tail: string): void => {
    if (laterIds.length > 0) {
      heldEscapeTail = tail
    } else {
      session.writeReplayData(tail)
    }
  }

  const restoreImagesAfterPresent = async (): Promise<void> => {
    if (laterIds.length === 0) {
      return
    }
    // The replay may have entered the alternate screen earlier, or already left it.
    await writePlaceholderImages(session, ctx, laterIds, session.pane.terminal.buffer.active.type)
    if (heldEscapeTail && ctx.isCurrentReattachPayload()) {
      session.writeReplayData(heldEscapeTail)
    }
  }

  return { writeReplayText, writeEscapeTail, restoreImagesAfterPresent }
}
