import * as z from 'zod'
import { mobileFileMediaMime } from '../../../files/media/mobile-file-media'

export function isSafeBridgeRelativePath(relativePath: string): boolean {
  if (
    !relativePath ||
    relativePath.includes('\0') ||
    relativePath.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(relativePath)
  ) {
    return false
  }
  return relativePath
    .replace(/\\/g, '/')
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..')
}

// As native.file.share, for a workspace video copied into the gallery. A separate verb, so the page offers Save only where the shell can do it.
export const videoSaveParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1),
    relativePath: z
      .string()
      .refine(
        (path) =>
          isSafeBridgeRelativePath(path) && mobileFileMediaMime(path)?.startsWith('video/') === true
      ),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional()
  }),
  z.strictObject({ action: z.literal('cancel') })
])
export const videoSaveResultSchema = z.strictObject({})
