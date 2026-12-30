import * as z from 'zod'
import { foldSearchText } from '../../../src/shared/locale-lowercase-index'
import { defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

export function foldArtifactSearchText(text: string): string {
  // Order marks before folding dotted I without decomposing unrelated accents.
  return foldSearchText(text.replace(/[Ii\u0130\u0131]\p{M}+/gu, (part) => part.normalize('NFD')))
}

const item = z
  .object({
    shareUrl: z
      .string()
      .regex(
        /^https:\/\/(?:share\.onorca\.dev|share\.orca\.dev|share-staging\.onorca\.dev|staging\.share\.onorca\.dev)\/a\/[A-Za-z0-9_-]{1,128}$/
      ),
    artifact: z.object({
      slug: z.string().min(1),
      title: z.string().nullish(),
      originalFileName: z.string().nullish(),
      sourceContentType: z.string(),
      updatedAt: z.string(),
      expiresAt: z.string()
    })
  })
  .transform(({ artifact, shareUrl }) => {
    const title = artifact.title?.trim() || artifact.originalFileName || artifact.slug
    return {
      artifact,
      shareUrl,
      title,
      updated: Date.parse(artifact.updatedAt) || 0,
      searchText: foldArtifactSearchText(
        [
          title,
          artifact.originalFileName,
          artifact.slug,
          // Keeping `text/` would make "text" match every artifact.
          artifact.sourceContentType.replace(/^text\//, '')
        ].join('\n')
      )
    }
  })

export type MobileArtifact = z.infer<typeof item>

export const artifactList = defineRpcOperation({
  name: 'artifacts.mobile-list',
  method: 'artifacts.mobileList',
  barrier: 'on-settle',
  acceptance: 'require-result-or-throw',
  read: rpcResultVariant(
    'artifact-page',
    z.discriminatedUnion('status', [
      z.object({
        status: z.literal('ok'),
        value: z.object({
          artifacts: z.array(item),
          nextCursor: z.string().min(1).nullish()
        })
      }),
      z.object({ status: z.literal('reconnect-required') }),
      z.object({ status: z.literal('disabled') }),
      z.object({ status: z.literal('unconfigured') })
    ])
  )
})
