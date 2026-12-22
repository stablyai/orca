// Orca's client ID metadata document as this computer sees it, read before a sign-in names it.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getMainHttpClient } from '../../network/http-client'
import { ORCA_CLIENT_METADATA_URL, documentFetch } from './bot-tool-oauth'

const DOCUMENT_DEADLINE_MS = 5_000

const OrcaDocument = lazyZodSchema(() =>
  z.looseObject({
    client_id: z.literal(ORCA_CLIENT_METADATA_URL),
    redirect_uris: z.array(z.string()).refine((uris) => uris.includes('http://127.0.0.1/callback')),
    token_endpoint_auth_method: z.literal('none')
  })
)

/**
 * `served`: a server that fetches it can read it. `missing`: the address answers with something
 * else, as before it is first published. `unknown`: no answer, or a server error.
 */
export async function orcaDocumentState(
  signal?: AbortSignal
): Promise<'served' | 'missing' | 'unknown'> {
  const send =
    documentFetch() ?? ((url: string, init: RequestInit) => getMainHttpClient().fetch(url, init))
  try {
    const response = await send(ORCA_CLIENT_METADATA_URL, {
      // A redirect counts as missing: servers must not follow one.
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.any(
        [AbortSignal.timeout(DOCUMENT_DEADLINE_MS), signal].filter((s): s is AbortSignal => !!s)
      )
    })
    if (response.status >= 500 || response.status === 429 || response.status === 408) {
      await response.body?.cancel().catch(() => undefined)
      return 'unknown'
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined)
      return 'missing'
    }
    const text = await response.text()
    try {
      return OrcaDocument.safeParse(JSON.parse(text)).success ? 'served' : 'missing'
    } catch {
      return 'missing'
    }
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return 'unknown'
  }
}
