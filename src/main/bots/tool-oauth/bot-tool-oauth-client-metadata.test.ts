import { describe, expect, it } from 'vitest'
import { ORCA_CLIENT_METADATA_URL } from './bot-tool-oauth'
import { botToolRedirectUri } from './bot-tool-sign-in-flows'
import {
  clientDocumentAllows,
  orcaClientMetadata
} from './bot-tool-oauth-client-metadata.test-support'

describe('Orca’s client ID metadata document', () => {
  it('names the client id Orca sends, as a public client returning to Orca on any loopback port', () => {
    const document = orcaClientMetadata()
    expect(document.client_id).toBe(ORCA_CLIENT_METADATA_URL)
    expect(document.token_endpoint_auth_method).toBe('none')
    expect(document.grant_types).toEqual(['authorization_code', 'refresh_token'])
    // No port: a server comparing exact strings would take only that one port.
    expect(document.redirect_uris).toEqual(['http://127.0.0.1/callback'])
    for (const port of [43210, 61234]) {
      const request = new URLSearchParams({
        client_id: ORCA_CLIENT_METADATA_URL,
        redirect_uri: botToolRedirectUri(port)
      })
      expect(clientDocumentAllows(request, 'authorization_code')).toBe(true)
    }
  })
})
