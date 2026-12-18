import { expect, it } from 'vitest'
import { googleSignInScopes } from '../../shared/google/google-scopes'
import type { GoogleHttp } from './google-token-endpoint'
import { checkGoogleServices } from './google-readiness'

function heldBody(status: number): { response: Response; released: () => boolean } {
  let released = false
  const body = new ReadableStream({
    pull() {},
    cancel() {
      released = true
    }
  })
  return { response: new Response(body, { status }), released: () => released }
}

it('releases a readiness body it does not read, and still reads a refusal', async () => {
  const drive = heldBody(200)
  const docs = heldBody(404)
  const sheets = heldBody(400)
  const http: GoogleHttp = async (url) => {
    if (url.includes('/drive/')) {
      return drive.response
    }
    if (url.includes('docs.googleapis.com')) {
      return docs.response
    }
    if (url.includes('sheets.googleapis.com')) {
      return sheets.response
    }
    if (url.includes('people.googleapis.com')) {
      return new Response(JSON.stringify({ error: { message: 'Mail service not enabled' } }), {
        status: 403,
        headers: { 'content-type': 'application/json' }
      })
    }
    throw new Error(`unexpected probe ${url}`)
  }

  const services = await checkGoogleServices({
    http,
    accessToken: 'access-token',
    grantedScopes: googleSignInScopes(['files']),
    choices: ['files']
  })

  expect(services).toEqual([
    { service: 'drive', state: 'ready' },
    { service: 'docs', state: 'ready' },
    { service: 'sheets', state: 'ready' },
    {
      service: 'contacts',
      state: 'blocked-by-admin',
      detail: 'Mail service not enabled'
    }
  ])
  expect(drive.released()).toBe(true)
  expect(docs.released()).toBe(true)
  expect(sheets.released()).toBe(true)
})
