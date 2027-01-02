// Orca signs in to MCP servers as this document, at this address, for every user. Runs before every
// site build, so a deploy that would change or drop it fails instead.
import { deepStrictEqual } from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const path = 'public/docs/oauth/client-metadata.json'

deepStrictEqual(
  JSON.parse(readFileSync(path, 'utf8')),
  {
    client_id: 'https://orca.dev/docs/oauth/client-metadata.json',
    client_name: 'Orca',
    client_uri: 'https://orca.dev',
    application_type: 'native',
    redirect_uris: ['http://127.0.0.1/callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none'
  },
  `${path} is Orca’s identity at MCP servers: changing it signs people out.`
)
