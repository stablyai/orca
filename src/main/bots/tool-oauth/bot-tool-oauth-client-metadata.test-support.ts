// Orca's checked-in client ID metadata document, and what an authorization server that fetches it
// checks of each request, for tests that play that server.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

const ClientMetadataDocument = lazyZodSchema(() =>
  z.looseObject({
    client_id: z.string(),
    redirect_uris: z.array(z.string()),
    grant_types: z.array(z.string()),
    response_types: z.array(z.string()),
    token_endpoint_auth_method: z.string()
  })
)

/** The document as a server that fetches it would read it. */
export function orcaClientMetadata(): z.infer<typeof ClientMetadataDocument> {
  const path = join(
    import.meta.dirname,
    '../../../../docs/site/public/docs/oauth/client-metadata.json'
  )
  return ClientMetadataDocument.parse(JSON.parse(readFileSync(path, 'utf8')))
}

/** A client_id that is a URL: the server fetches the client's document instead of a registration. */
export const namesClientDocument = (params: URLSearchParams): boolean =>
  params.get('client_id')?.startsWith('https://') === true

const portless = (address: string): string => {
  const url = new URL(address)
  if (url.hostname === '127.0.0.1' || url.hostname === '[::1]') {
    url.port = ''
  }
  return url.href
}

/**
 * Whether a server holding the document takes this request from its client: the client_id is the
 * document's, it has no secret, it may use the grant, and a loopback redirect matches a listed one
 * on everything but the port (RFC 8252 §7.3).
 */
export function clientDocumentAllows(params: URLSearchParams, grant: string): boolean {
  const document = orcaClientMetadata()
  const redirect = params.get('redirect_uri')
  return (
    params.get('client_id') === document.client_id &&
    !params.has('client_secret') &&
    document.token_endpoint_auth_method === 'none' &&
    document.grant_types.includes(grant) &&
    (grant !== 'authorization_code' || document.response_types.includes('code')) &&
    (redirect === null ||
      document.redirect_uris.some((listed) => portless(listed) === portless(redirect)))
  )
}
