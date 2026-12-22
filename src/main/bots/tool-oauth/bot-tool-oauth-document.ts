// Orca's client ID metadata document as this computer sees it, read before a sign-in names it.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { readFetchResponseBytesWithinLimit } from '../../../shared/network/fetch-response-body'
import { getMainHttpClient } from '../../network/http-client'
import { ORCA_CLIENT_METADATA_URL, documentFetch } from './bot-tool-oauth'

const DOCUMENT_DEADLINE_MS = 5_000
const DOCUMENT_LIMIT = 64 * 1024

const OrcaDocument = lazyZodSchema(() =>
  z.looseObject({
    client_id: z.literal(ORCA_CLIENT_METADATA_URL),
    redirect_uris: z.array(z.string()).refine((uris) => uris.includes('http://127.0.0.1/callback')),
    token_endpoint_auth_method: z.literal('none')
  })
)

/**
 * `served`: a server that fetches it can read it. `missing`: not found, as before it is first
 * published, or another JSON file. `unknown`: no answer, or one that may be meant for this computer
 * only, such as a proxy's 403, redirect or block page.
 */
export async function orcaDocumentState(
  signal?: AbortSignal
): Promise<'served' | 'missing' | 'unknown'> {
  const send =
    documentFetch() ?? ((url: string, init: RequestInit) => getMainHttpClient().fetch(url, init))
  try {
    const response = await send(ORCA_CLIENT_METADATA_URL, {
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.any(
        [AbortSignal.timeout(DOCUMENT_DEADLINE_MS), signal].filter((s): s is AbortSignal => !!s)
      )
    })
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined)
      return response.status === 404 || response.status === 410 ? 'missing' : 'unknown'
    }
    const body = await readFetchResponseBytesWithinLimit(response, DOCUMENT_LIMIT)
    const answer: unknown = JSON.parse(new TextDecoder().decode(body))
    return OrcaDocument.safeParse(answer).success ? 'served' : 'missing'
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return 'unknown'
  }
}
