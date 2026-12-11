import type React from 'react'
import { DEFAULT_BOT_AVATAR_COLOR } from '../../../../shared/bots/bot-avatar-color'
import { pictureTintFor } from './avatar-picture-tint'
import { NewBotTopBand } from './NewBotDialogFooter'

/** New bot's top band, its colour read from the picture: a mascot's band is its tile color; a
 *  picture's is its background's, read when it was taken in (none for a transparent edge). */
export function NewBotPictureBand({
  picture
}: {
  picture: { shownUpload: string | null; color: string | null }
}): React.JSX.Element | null {
  const band = picture.shownUpload
    ? pictureTintFor(picture.shownUpload)
    : (picture.color ?? DEFAULT_BOT_AVATAR_COLOR)
  return <NewBotTopBand band={band} />
}
