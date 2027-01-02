import * as z from 'zod'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'

const SEARCH_WORD_SEPARATOR = /\s+/

export function foldArtifactSearchText(text: string): string {
  // Order marks before folding dotted I without decomposing unrelated accents.
  return foldSearchText(text.replace(/[Ii\u0130\u0131]\p{M}+/gu, (part) => part.normalize('NFD')))
}

export const ARTIFACT_URL =
  /^https:\/\/(?:share\.onorca\.dev|share\.orca\.dev|share-staging\.onorca\.dev|staging\.share\.onorca\.dev)\/a\/[A-Za-z0-9_-]{1,128}$/

const item = z
  .object({
    shareUrl: z.string().regex(ARTIFACT_URL),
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

export function filterMobileArtifactsBySearch(
  items: readonly MobileArtifact[],
  query: string
): MobileArtifact[] {
  const trimmed = query.trim()
  if (!trimmed) {
    return [...items]
  }
  // Why per word: searchText joins fields in a fixed order, and a person may type words in any order.
  const words = [...new Set(foldArtifactSearchText(trimmed).split(SEARCH_WORD_SEPARATOR))].map(
    toComposedSearchQuery
  )
  return items.filter((item) =>
    words.every((word) => includesComposedSearchText(item.searchText, word))
  )
}

// 120 characters of any script, percent-encoded, stay inside the page bridge's 2,048 for an address.
const MAX_ROUTE_TITLE = 120

/** The app's screen for one artifact, which the page asks for too. */
export function artifactHref({ shareUrl, title, artifact }: MobileArtifact) {
  return {
    pathname: '/artifact',
    params: {
      url: shareUrl,
      title: Array.from(title).slice(0, MAX_ROUTE_TITLE).join(''),
      ...(artifact.sourceContentType === 'text/html' ? { html: '1' } : {})
    }
  } as const
}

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
