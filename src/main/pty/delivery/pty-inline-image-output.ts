import { pendingPtyDataText } from './pending-pty-chunks'
import type { PendingPtyData } from './pty-pending-data-drain-contract'

/** Kitty graphics other than queries and deletes, Sixel, and iTerm2 inline files. */
const INLINE_IMAGE_RE =
  // oxlint-disable-next-line no-control-regex -- terminal image protocols start with ESC or C1 DCS
  /(?:\x1bP|\x90)[\d;]*q|\x1b(?:_G(?!(?:[^;\x1b]*,)?a=[dq]\b)|\]1337;(?:Multipart)?File=(?:[^:\x07\x1b]*;)?inline=1\b)/

/** `startEscapeBoundary` recovers an introducer split right after ESC or inside Sixel parameters. */
export function hasInlineImageOutput(data: string, startEscapeBoundary: string | null): boolean {
  return INLINE_IMAGE_RE.test(startEscapeBoundary ? startEscapeBoundary + data : data)
}

export function pendingDrewInlineImage(pending: PendingPtyData): boolean {
  return hasInlineImageOutput(pendingPtyDataText(pending), pending.startEscapeBoundary ?? null)
}
