import { get } from 'node:http'
import { afterEach, expect, it, vi } from 'vitest'
import { beginOrcaCloudPkceFlow } from './profile-cloud-pkce'

afterEach(() => {
  vi.useRealTimers()
})

it('still accepts a browser return at the end of the ten minutes the server allows', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const opened = Promise.withResolvers<URL>()
  const flow = beginOrcaCloudPkceFlow(
    {
      apiBaseUrl: 'https://cloud.example.test',
      authorizeEndpoint: 'https://cloud.example.test/authorize',
      sessionEndpoint: 'https://cloud.example.test/session',
      refreshEndpoint: 'https://cloud.example.test/refresh',
      capabilitiesEndpoint: 'https://cloud.example.test/capabilities',
      profileEndpoint: 'https://cloud.example.test/profile',
      orgEndpoint: 'https://cloud.example.test/org',
      logoutEndpoint: 'https://cloud.example.test/logout',
      relayTokenEndpoint: 'https://cloud.example.test/relay-token',
      connectorTokenEndpoint: 'https://cloud.example.test/connector-token',
      relayDirectorUrl: 'https://cloud.example.test/relay',
      clientId: 'example-client',
      scope: 'openid'
    },
    'example-profile',
    { openBrowser: async (url) => opened.resolve(new URL(url)) }
  )
  flow.catch(() => {})
  const authorize = await opened.promise

  // The page loaded 20 seconds after Orca started waiting, and the person used all ten minutes.
  vi.advanceTimersByTime(20_000 + 10 * 60_000)

  const back = new URL(authorize.searchParams.get('redirect_uri')!)
  back.searchParams.set('code', 'example-code')
  back.searchParams.set('state', authorize.searchParams.get('state')!)
  get(back, (response) => response.resume()).on('error', () => {})

  const returned = await flow
  returned.respond({ status: 'connected' })
  expect(returned.code).toBe('example-code')
})
