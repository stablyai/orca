import { parentPort } from 'node:worker_threads'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  decodeHtmlBody,
  readLinkPreviewMetadata
} from '../../link-preview/link-preview-page-metadata'
import { installWorkerSendLedger } from '../../worker-threads/worker-send-ledger'
import { extractHtmlTitle, findIconHref } from './html-head-tags'
import type { PageMetadataRequest, PageMetadataResponse } from './page-metadata-client'

installWorkerSendLedger('orca-page-metadata')
if (!parentPort) {
  throw new Error('Page metadata worker requires a parent port.')
}
const port = parentPort

port.on('message', ({ id, body, link }: PageMetadataRequest) => {
  const result: PageMetadataResponse = { id, metadata: null }
  try {
    const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength)
    if (link) {
      const xhtml = link.contentType.split(';')[0].trim().toLowerCase() === 'application/xhtml+xml'
      result.metadata = readLinkPreviewMetadata(
        decodeHtmlBody(bytes, link.contentType, xhtml),
        new URL(link.url),
        xhtml
      )
    } else {
      const html = bytes.toString('utf8')
      const title = extractHtmlTitle(html)
      result.metadata = {
        title: title === null ? null : sliceAtCodeUnitLimit(title, 120),
        iconHref: findIconHref(html) ?? '/favicon.ico',
        description: null,
        siteName: null,
        imageUrl: null
      }
    }
  } catch {
    // Malformed metadata should not take down the parser for other pages.
  }
  port.postMessage(result)
})
