import * as z from 'zod'
import { isDocPreviewGrantId } from '../../../../../src/shared/document-preview/doc-preview-scheme'

export const BRIDGE_DOC_PREVIEW_VERB = 'native.docPreview'

export function isMobileDocPreviewPath(path: string): boolean {
  return (
    path.length <= 4096 &&
    path
      .split('/')
      .every(
        (segment) =>
          segment.length > 0 && segment !== '.' && segment !== '..' && !/[\\:\p{Cc}]/u.test(segment)
      )
  )
}

export function isMobileHtmlPath(path: string): boolean {
  return isMobileDocPreviewPath(path) && /\.html?$/i.test(path)
}

export const docPreviewParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('open'),
    worktreeId: z.string().min(1).max(1024),
    entryRelativePath: z.string().max(4096),
    executionHost: z.templateLiteral(['runtime:', z.string().min(1)]).optional(),
    allowWorkspaceResources: z.literal(true).optional()
  }),
  z.strictObject({ action: z.literal('close'), grantId: z.string().refine(isDocPreviewGrantId) })
])

export const docPreviewResultSchema = z.strictObject({
  preview: z
    .strictObject({
      grantId: z.string().refine(isDocPreviewGrantId),
      url: z.string().max(8192)
    })
    .refine(
      ({ grantId, url }) =>
        url.startsWith(`orca-mobile-preview://${grantId}/`) ||
        url.startsWith(`https://${grantId}.orca-mobile-preview.invalid/`)
    )
    .nullable()
})

export type MobileDocPreviewSource = Omit<
  Extract<z.infer<typeof docPreviewParamsSchema>, { action: 'open' }>,
  'action'
>

export function hasMobileDocPreviewGrant(grants: readonly string[] | undefined): boolean {
  return grants?.includes(BRIDGE_DOC_PREVIEW_VERB) === true
}

export type MobileDocPreview = NonNullable<z.infer<typeof docPreviewResultSchema>['preview']>

export type MobileDocPreviewBridge = {
  connected: boolean
  open: (source: MobileDocPreviewSource) => Promise<MobileDocPreview | null>
  close: (grantId: string) => Promise<void>
}
