import * as z from 'zod'
import { BRIDGE_MEDIA_MAX_LIVE_HANDLES, mediaItemSchema } from './bridge-media-verbs'

// The shell draws the recent photos itself and stages only the ones the user taps there.
// The page never sees the photo library: no ids, no thumbnails, only staged handles, read with native.media.read.
export const BRIDGE_RECENT_PHOTOS_VERB = 'native.media.recent'

export const recentPhotosParamsSchema = z.strictObject({})

// Empty when the user closed the sheet without attaching.
export const recentPhotosResultSchema = z.strictObject({
  items: z.array(mediaItemSchema).max(BRIDGE_MEDIA_MAX_LIVE_HANDLES)
})

/** The recent photos verb's row in the shell's native verb table. */
export const RECENT_PHOTOS_VERB_ROW = {
  [BRIDGE_RECENT_PHOTOS_VERB]: {
    params: recentPhotosParamsSchema,
    result: recentPhotosResultSchema
  }
} as const
