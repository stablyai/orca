import { protocol } from 'electron'
import { JIRA_IMAGE_SCHEME, jiraImageReference } from '../../../shared/jira/jira-attachment-image'

/** Backend mode: main streams the image itself, so the reader returns the finished response. */
export type JiraAttachmentImageReader = (
  reference: string,
  signal?: AbortSignal
) => Promise<Response | null>

export const JIRA_IMAGE_CUSTOM_SCHEME: Electron.CustomScheme = {
  scheme: JIRA_IMAGE_SCHEME,
  privileges: { standard: true, secure: true, stream: true }
}

export async function handleJiraImageRequest(
  request: Request,
  readImage?: JiraAttachmentImageReader
): Promise<Response> {
  const reference = jiraImageReference(request.url)
  if (!reference) {
    return new Response(null, { status: 404 })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405 })
  }
  try {
    if (readImage) {
      const response = await readImage(reference, request.signal)
      if (response && request.method === 'HEAD') {
        await response.body?.cancel().catch(() => {})
        return new Response(null, { headers: response.headers })
      }
      return response ?? new Response(null, { status: 404 })
    }
    const { readGrantedAttachmentImage } = await import('./image-read')
    const image = await readGrantedAttachmentImage(reference, request.signal)
    if (!image) {
      return new Response(null, { status: 404 })
    }
    return new Response(request.method === 'HEAD' ? null : image.data, {
      headers: {
        'Content-Type': image.mimeType,
        'Content-Length': String(image.data.byteLength),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }
    })
  } catch {
    return new Response(null, { status: 404 })
  }
}

export function installJiraImageProtocolHandler(): void {
  protocol.handle(JIRA_IMAGE_SCHEME, handleJiraImageRequest)
}
