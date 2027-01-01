import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { resolveTerminalInlineImagesEnabled } from '#shared/terminal/images/terminal-inline-images-settings'
import type { TerminalBufferKind } from '#shared/terminal/predictive-echo/contracts'
import { splitAtAlternateScreenEntry } from '#shared/terminal/protocol/escape/terminal-alternate-screen-split'
import { primeTerminalImageAddon } from '@/lib/pane-manager/terminal-rendering/terminal-image-addon-loader'
import { useAppStore } from '@/store/index'
import { hasPlaceholderCells, readPlaceholderImageIds } from './placeholder-image-ids'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

type ImageReplaySession = Pick<ConnectPanePtySession, 'pane' | 'writeReplayData'>

type ImageReplayTarget = {
  ptyId: string
  /** Stream position of the painted text, which cursor images must match. */
  paintedSeq?: number
  /** False once another rebuild owns the pane. */
  isCurrent: () => boolean
}

function canRestoreImages(ptyId: string): boolean {
  return (
    !isRemoteRuntimePtyId(ptyId) &&
    resolveTerminalInlineImagesEnabled(useAppStore.getState().settings?.terminalInlineImages)
  )
}

type NamedPlaceholderImages = {
  /** The text up to the alternate screen's entry; empty when it never enters. */
  normalAnsi: string
  normalIds: number[]
  laterAnsi: string
  /** Repeats ids of the normal text: each screen has its own placements. */
  laterIds: number[]
}

/** Which images a replay's placeholder cells name; null when it has no such cells. */
function namePlaceholderImages(writes: string[]): NamedPlaceholderImages | null {
  if (!writes.some(hasPlaceholderCells)) {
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

async function writeImages(
  session: ImageReplaySession,
  target: ImageReplayTarget,
  imageIds: number[],
  screen: TerminalBufferKind
): Promise<void> {
  const commands = await window.api.pty
    .getPlaceholderImages(target.ptyId, imageIds, screen, target.paintedSeq)
    .catch((): string[] => [])
  if (commands.length > 0) {
    // A reloaded window replays before its image decoder has loaded.
    await primeTerminalImageAddon()
  }
  if (target.isCurrent()) {
    commands.forEach((command) => session.writeReplayData(command))
  }
}

/** Paints a replay's text, then the images it showed, whose decoding would hold the text back. */
export function createPlaceholderImageReplay(
  session: ImageReplaySession,
  target: ImageReplayTarget
): {
  /** A promise only when images must go in first; it resolves false once the payload is stale. */
  writeReplayText: (writes: string[]) => Promise<boolean> | null
  /** For a caller whose live output may not wait: only the screen it ends on gets images. */
  writeReplayTextAtOnce: (writes: string[]) => void
  writeEscapeTail: (tail: string) => void
  restoreImagesAfterPresent: () => Promise<void>
  /** Live output follows now: no image may split it, and the held escape must precede it. */
  stop: () => void
} {
  const restoresImages = canRestoreImages(target.ptyId)
  let laterIds: number[] = []
  /** An image write would break the snapshot's open escape, so that waits for them. */
  let heldEscapeTail = ''
  let stopped = false
  const imageTarget = { ...target, isCurrent: () => !stopped && target.isCurrent() }

  const writeReplayText = (writes: string[]): Promise<boolean> | null => {
    const images = restoresImages ? namePlaceholderImages(writes) : null
    laterIds = images?.laterIds ?? []
    if (!images || images.normalIds.length === 0) {
      writes.forEach((write) => session.writeReplayData(write))
      return null
    }
    session.writeReplayData(images.normalAnsi)
    return writeImages(session, imageTarget, images.normalIds, 'normal').then(() => {
      if (!target.isCurrent()) {
        return false
      }
      session.writeReplayData(images.laterAnsi)
      return true
    })
  }

  const writeReplayTextAtOnce = (writes: string[]): void => {
    laterIds = (restoresImages && namePlaceholderImages(writes)?.laterIds) || []
    writes.forEach((write) => session.writeReplayData(write))
  }

  const writeEscapeTail = (tail: string): void => {
    if (restoresImages && !stopped) {
      heldEscapeTail = tail
    } else {
      session.writeReplayData(tail)
    }
  }

  const releaseEscapeTail = (): void => {
    const tail = heldEscapeTail
    heldEscapeTail = ''
    if (tail && target.isCurrent()) {
      session.writeReplayData(tail)
    }
  }

  const stop = (): void => {
    stopped = true
    releaseEscapeTail()
  }

  const restoreImagesAfterPresent = async (): Promise<void> => {
    if (!restoresImages || stopped) {
      return
    }
    // Asked even without named images: no cell tells of one drawn at the cursor.
    // The replay may have entered the alternate screen earlier, or already left it.
    await writeImages(session, imageTarget, laterIds, session.pane.terminal.buffer.active.type)
    releaseEscapeTail()
  }

  return {
    writeReplayText,
    writeReplayTextAtOnce,
    writeEscapeTail,
    restoreImagesAfterPresent,
    stop
  }
}
