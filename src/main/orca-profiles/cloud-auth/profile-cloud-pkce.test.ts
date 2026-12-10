import { get, type IncomingHttpHeaders } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import type { OrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { beginOrcaCloudPkceFlow } from './profile-cloud-pkce'

// Security-boundary contract for the loopback return (restored minimal from the
// suite deleted in #46786): real flow over real HTTP, only the browser open stubbed.
const config: OrcaCloudAuthConfig = {
  apiBaseUrl: 'https://login.onorca.dev',
  authorizeEndpoint: 'https://login.onorca.dev/v1/desktop/auth/authorize',
  sessionEndpoint: 'https://login.onorca.dev/v1/desktop/auth/session',
  refreshEndpoint: 'https://login.onorca.dev/v1/desktop/auth/refresh',
  capabilitiesEndpoint: 'https://login.onorca.dev/v1/desktop/auth/capabilities',
  profileEndpoint: 'https://login.onorca.dev/v1/desktop/auth/profile',
  orgEndpoint: 'https://login.onorca.dev/v1/desktop/auth/org',
  logoutEndpoint: 'https://login.onorca.dev/v1/desktop/auth/logout',
  relayTokenEndpoint: 'https://login.onorca.dev/v1/desktop/auth/relay-token',
  connectorTokenEndpoint: 'https://login.onorca.dev/v1/desktop/auth/connector-token',
  relayDirectorUrl: 'https://relay.onorca.dev',
  clientId: 'orca-desktop',
  scope: 'openid profile email offline_access'
}

type HttpResponse = { body: string; headers: IncomingHttpHeaders; statusCode: number | undefined }

// A held tab streams its first part at once and ends only after `respond()`.
function startGet(
  url: string,
  headers?: Record<string, string>
): {
  response: Promise<HttpResponse>
  ended: () => boolean
} {
  let ended = false
  const response = new Promise<HttpResponse>((resolve, reject) => {
    const request = get(url, { headers }, (res) => {
      res.setEncoding('utf-8')
      let body = ''
      res.on('data', (chunk: string) => {
        body += chunk
      })
      res.on('end', () => {
        ended = true
        resolve({ body, headers: res.headers, statusCode: res.statusCode })
      })
    })
    request.on('error', reject)
  })
  return { response, ended: () => ended }
}

function callbackUrl(redirectUri: string, params: Record<string, string>): string {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value)
  }
  return url.toString()
}

const controllers: AbortController[] = []

afterEach(() => {
  for (const controller of controllers.splice(0)) {
    controller.abort()
  }
})

async function startedFlow(): Promise<{
  flow: ReturnType<typeof beginOrcaCloudPkceFlow>
  redirectUri: string
  state: string
}> {
  const authorized = Promise.withResolvers<string>()
  const controller = new AbortController()
  controllers.push(controller)
  const flow = beginOrcaCloudPkceFlow(config, 'local-default', {
    openBrowser: async () => {},
    onAuthorizeUrl: (url) => authorized.resolve(url),
    signal: controller.signal
  })
  const authorizeUrl = new URL(await authorized.promise)
  const redirectUri = authorizeUrl.searchParams.get('redirect_uri')
  const state = authorizeUrl.searchParams.get('state')
  if (!redirectUri || !state) {
    throw new Error('Expected PKCE flow to create redirect_uri and state')
  }
  return { flow, redirectUri, state }
}

describe('Orca cloud PKCE loopback return', () => {
  it('ignores wrong-Host and wrong-state hits, then holds the tab until respond()', async () => {
    const { flow, redirectUri, state } = await startedFlow()

    const wrongHost = await startGet(callbackUrl(redirectUri, { code: 'x', state }), {
      host: 'attacker.example'
    }).response
    expect(wrongHost.statusCode).toBe(421)

    const wrongState = await startGet(
      callbackUrl(redirectUri, { code: 'wrong-code', state: 'wrong-state' })
    ).response
    expect(wrongState.statusCode).toBe(400)
    expect(wrongState.body).toBe('Invalid Orca sign-in response.')
    expect(wrongState.headers['content-security-policy']).toContain("default-src 'none'")

    // The listener survived both strays: a valid return is accepted at once...
    const tab = startGet(callbackUrl(redirectUri, { code: 'real-code', state }))
    const returned = await flow
    expect(returned).toMatchObject({ code: 'real-code', redirectUri, state })
    // ...but its page stays open until the app answers after the exchange.
    expect(tab.ended()).toBe(false)

    const second = await startGet(callbackUrl(redirectUri, { code: 'real-code', state })).response
    expect(second.statusCode).toBe(410)

    returned.respond({ status: 'connected' })
    const page = await tab.response
    expect(page.statusCode).toBe(200)
    expect(page.headers['cache-control']).toBe('no-store')
    expect(page.headers['content-security-policy']).toContain("default-src 'none'")
    expect(page.body).toContain('Finishing sign-in…')
    expect(page.body).toContain('Signed in to Orca')
  })

  it('rejects a provider access_denied return that matches the flow state', async () => {
    const { flow, redirectUri, state } = await startedFlow()
    const observed = flow.catch((error: unknown) => error)

    const response = await startGet(callbackUrl(redirectUri, { error: 'access_denied', state }))
      .response

    expect(response.statusCode).toBe(400)
    expect(response.body).toBe('Orca sign-in was cancelled.')
    await expect(observed).resolves.toMatchObject({ message: 'orca_cloud_auth_denied' })
  })
})
