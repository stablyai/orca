import { useEffect, useMemo, useState } from 'react'
import * as z from 'zod'
import type { MarkdownDocument } from '../../../../src/shared/file-listing/file-document'
import {
  getMarkdownDocumentIndex,
  resolveMarkdownDocLink
} from '../../../../src/shared/markdown/markdown-doc-links'
import { headingAnchorId } from '../../components/markdown/links/markdown-heading-anchors'
import type { MobileMarkdownDocLinks } from '../../components/markdown/links/mobile-markdown-links-context'
import { translate } from '../../i18n/mobile-i18n'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import {
  createMobileFilePreviewHref,
  type MobileFilePreviewHref,
  type MobileFilePreviewRouteParams
} from '../preview/mobile-file-preview-route'

const markdownDocumentsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.list-markdown-documents-or-skip',
    method: 'files.listMarkdownDocuments',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'markdown-documents',
      z.array(
        z.looseObject({
          filePath: z.string(),
          relativePath: z.string(),
          basename: z.string(),
          name: z.string()
        })
      )
    )
  })
)

type Listing = {
  client: UnvalidatedRpcRequestPort
  worktreeId: string
  documents: MarkdownDocument[]
}

/** The `[[wikilinks]]` of a previewed workspace document, resolved as on desktop. Null leaves them as
 *  text: no workspace to search, a shared bot's folder, or a host that cannot list its documents. */
export function useMobileMarkdownDocLinks({
  client,
  linkParams,
  connected,
  content,
  pushPreviewRoute,
  onOpenFailed
}: {
  client: UnvalidatedRpcRequestPort | null | undefined
  linkParams: MobileFilePreviewRouteParams | null
  connected: boolean
  content: string
  pushPreviewRoute: (href: MobileFilePreviewHref) => void
  onOpenFailed: (message: string) => void
}): MobileMarkdownDocLinks | null {
  const [listing, setListing] = useState<Listing | null>(null)
  const inWorkspace =
    linkParams?.relativePath !== undefined &&
    linkParams.source !== 'terminalArtifact' &&
    linkParams.confined !== '1'
  // The listing covers the whole workspace, so only a document that may use it asks.
  const worktreeId = inWorkspace && content.includes('[[') ? linkParams.worktreeId : null

  useEffect(() => {
    if (!client || !connected || worktreeId === null) {
      return
    }
    let active = true
    void markdownDocumentsRead
      .request(client, { worktree: `id:${worktreeId}` })
      .then((reply) => markdownDocumentsRead.interpret(reply))
      .then(
        (result) => {
          if (active && result.accepted) {
            setListing({ client, worktreeId, documents: result.value })
          }
        },
        () => {}
      )
    return () => {
      active = false
    }
  }, [client, connected, worktreeId])

  const documents =
    listing?.client === client && listing?.worktreeId === worktreeId ? listing.documents : null
  return useMemo(() => {
    if (!documents || !linkParams) {
      return null
    }
    const index = getMarkdownDocumentIndex(documents)
    return {
      opens: (target) => resolveMarkdownDocLink(target, index).status === 'resolved',
      open: (target) => {
        const resolution = resolveMarkdownDocLink(target, index)
        if (resolution.status !== 'resolved') {
          onOpenFailed(
            resolution.status === 'ambiguous'
              ? translate(
                  'files.markdownDocLink.ambiguous',
                  'More than one document matches {{target}}',
                  { target }
                )
              : translate('files.markdownDocLink.notFound', 'Document not found: {{target}}', {
                  target
                })
          )
          return
        }
        pushPreviewRoute(
          createMobileFilePreviewHref({
            hostId: linkParams.hostId,
            worktreeId: linkParams.worktreeId,
            worktreeName: linkParams.worktreeName,
            source: 'worktree',
            relativePath: resolution.document.relativePath,
            ...(resolution.heading ? { anchor: headingAnchorId(resolution.heading) } : {})
          })
        )
      }
    }
  }, [documents, linkParams, onOpenFailed, pushPreviewRoute])
}
