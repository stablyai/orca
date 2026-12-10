import { jiraBinaryRequest } from '../authenticated-request'
import { getClients } from '../client'
import { attachmentContentUrl } from './content-url'
import { attachmentImageGrant, isAttachmentImageGrantCurrent } from './image-grants'
import { readAttachmentImageBytes } from './image-bytes'
import type { AttachmentImageBytes } from './image-cache'

export async function readGrantedAttachmentImage(
  reference: string,
  signal?: AbortSignal
): Promise<AttachmentImageBytes | null> {
  const grant = attachmentImageGrant(reference)
  if (!grant) {
    return null
  }
  const client = (await getClients(grant.siteId)).find((entry) => entry.site.id === grant.siteId)
  if (!client) {
    return null
  }
  const image = await readAttachmentImageBytes(client, grant.meta, signal)
  if (!isAttachmentImageGrantCurrent(reference, grant) || signal?.aborted) {
    return null
  }
  return image
}

/** The download for a granted image, for main to fetch and stream when the backend owns Jira. */
export async function resolveGrantedAttachmentImageRequest(reference: string): Promise<{
  url: string
  headers: [string, string][]
  redirect: 'error' | 'follow'
  mimeType: string
} | null> {
  const grant = attachmentImageGrant(reference)
  if (!grant) {
    return null
  }
  const client = (await getClients(grant.siteId)).find((entry) => entry.site.id === grant.siteId)
  const url = client && attachmentContentUrl(client.site, grant.meta)
  if (!client || !url || !isAttachmentImageGrantCurrent(reference, grant)) {
    return null
  }
  const request = jiraBinaryRequest(client, url.toString())
  return {
    url: request.url.toString(),
    headers: [...request.headers.entries()],
    redirect: request.redirect,
    mimeType: grant.meta.mimeType
  }
}
