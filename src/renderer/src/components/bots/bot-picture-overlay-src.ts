// Which picture the enlarged bot avatar shows: the fresh read for the bot and upload version now
// on screen, never a read kept from an earlier bot or version while the dialog stayed mounted.

/** A finished fresh read and the source it belongs to; `src` is null when that source has no
 *  picture or its read failed. */
export type BotPictureFreshRead = { readonly key: string; readonly src: string | null }

/** A picture source that failed to load, and the source it belongs to. */
export type BotPictureFailedRead = { readonly key: string; readonly src: string }

/** The identity a fresh read belongs to: the bot on its host, and the upload version it names the
 *  bytes of (null for a non-upload avatar, which reads nothing fresh). */
export function botPictureSourceKey(hostId: string, botId: string, version: string | null): string {
  return `${hostId}\u0000${botId}\u0000${version ?? ''}`
}

/** The overlay's picture: while this source fresh read is still pending, the picture the tile
 *  already shows for it; once that read settles, its answer alone (null when it has no picture or
 *  failed, so the caller falls back to the large initial). A fresh read or a failure kept from
 *  another source never shows. */
export function botPictureOverlaySrc(input: {
  key: string
  fresh: BotPictureFreshRead | null
  shownSrc: string | null
  failed: BotPictureFailedRead | null
}): string | null {
  const settled = input.fresh?.key === input.key ? input.fresh : null
  const src = settled ? settled.src : input.shownSrc
  return src && !(input.failed?.key === input.key && input.failed.src === src) ? src : null
}
