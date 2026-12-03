import * as z from 'zod'
import { BRIDGE_MEDIA_MAX_LIVE_HANDLES, mediaItemSchema } from './bridge-media-verbs'

// A share from another app waits in the shell until the user opens a chat for it; that chat's page takes it once.
// Files come back as staged media handles, so the page reads and releases them with the media verbs it already holds.
export const BRIDGE_SHARE_TAKE_VERB = 'native.share.take'

// Shared text is a link or a paragraph; this bounds a pasted book well under the reply cap.
export const BRIDGE_SHARE_TEXT_MAX_CHARS = 64 * 1024

export const shareTakeParamsSchema = z.strictObject({})

// Empty text and no items: nothing waits for this page.
export const shareTakeResultSchema = z.strictObject({
  text: z.string().max(BRIDGE_SHARE_TEXT_MAX_CHARS),
  items: z.array(mediaItemSchema).max(BRIDGE_MEDIA_MAX_LIVE_HANDLES)
})

export type BridgeShareTakeResult = z.infer<typeof shareTakeResultSchema>
