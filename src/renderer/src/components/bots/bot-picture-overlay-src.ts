// Which picture the enlarged bot avatar shows: the fresh read for the bot and upload version now
// on screen, never a read kept from an earlier bot or version while the dialog stayed mounted.

/** A finished fresh read and the source it belongs to; `src` is null when that source has no
 *  picture or its read failed. */
export type BotPictureFreshRead = { readonly key: string; readonly src: string | null }

/** A picture source that failed to load, and the source it belongs to. Every failure for the
 *  current source is kept: remembering only the last one would alternate between the fresh
 *  picture and the tile picture when both fail. */
export type BotPictureFailedRead = { readonly key: string; readonly src: string }

/** The identity a fresh read belongs to: the bot on its host, and the upload version it names the
 *  bytes of (null for a non-upload avatar, which reads nothing fresh). */
export function botPictureSourceKey(hostId: string, botId: string, version: string | null): string {
  return `${hostId}\u0000${botId}\u0000${version ?? ''}`
}

/** The overlay's picture: this source's settled fresh read, else the non-held picture its tile
 *  already shows for it (while pending, and when the original is missing or failed to load). A
 *  source that failed to load is never picked again, and a read kept from another source never shows. */
export function botPictureOverlaySrc(input: {
  key: string
  fresh: BotPictureFreshRead | null
  shownSrc: string | null
  failed: readonly BotPictureFailedRead[]
}): string | null {
  const settled = input.fresh?.key === input.key ? input.fresh : null
  const isFailed = (src: string) =>
    input.failed.some((failure) => failure.key === input.key && failure.src === src)
  const shownSrc = input.shownSrc && !isFailed(input.shownSrc) ? input.shownSrc : null
  const freshSrc = settled?.src && !isFailed(settled.src) ? settled.src : null
  return freshSrc ?? shownSrc
}
