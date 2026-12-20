import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../profile-index-store', () => ({
  ensureActiveOrcaProfile: () => ({ profile: { cloud: { userId: 'usr_1' } } })
}))
vi.mock('../cloud-session/profile-cloud-session-refresh', () => ({
  runWithFreshOrcaCloudSession: async (
    _config: unknown,
    _active: unknown,
    _path: string,
    operation: (session: unknown) => Promise<unknown>
  ) => ({
    status: 'ok',
    value: await operation({ accessToken: 'access-1', capabilities: {} }),
    persistence: 'encrypted' as const
  })
}))

import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { setMainHttpClient } from '../../network/http-client'
import {
  acceptedTicketUrl,
  CLOUD_CONSOLE_TICKET_PATH,
  openOrcaCloudConsole
} from './cloud-console-link'

describe('acceptedTicketUrl', () => {
  const allowed = ['https://console.orca.dev', 'https://login.onorca.dev']

  it('opens a ticket URL only on an allowed origin, without credentials, over http(s)', () => {
    const ticket = 'https://console.orca.dev/console/ticket?t=abc'
    expect(acceptedTicketUrl(ticket, allowed)).toBe(ticket)
    expect(acceptedTicketUrl('https://console.orca.dev.evil.test/console', allowed)).toBeNull()
    expect(acceptedTicketUrl('https://evil.test/?u=https://console.orca.dev', allowed)).toBeNull()
    expect(acceptedTicketUrl('https://user:pw@console.orca.dev/console', allowed)).toBeNull()
    expect(acceptedTicketUrl('http://console.orca.dev/console', allowed)).toBeNull()
    expect(acceptedTicketUrl('javascript:alert(1)', allowed)).toBeNull()
    expect(acceptedTicketUrl('file:///etc/passwd', allowed)).toBeNull()
    expect(acceptedTicketUrl({ url: ticket }, allowed)).toBeNull()
    expect(acceptedTicketUrl('not a url', allowed)).toBeNull()
  })
})

describe('openOrcaCloudConsole', () => {
  afterEach(() => {
    setMainHttpClient(null)
    installFakeAppEnvironment()
  })

  it("mints the ticket through the app's session fetch by default", async () => {
    const sessionFetch = vi.fn(async (url: string) => {
      const ticketUrl = new URL('/console/ticket?t=abc', url).toString()
      return new Response(JSON.stringify({ url: ticketUrl }))
    })
    installFakeAppEnvironment({ isPackaged: () => true })
    setMainHttpClient({ fetch: sessionFetch, proxySession: () => null })
    const openBrowser = vi.fn(async () => undefined)
    await expect(openOrcaCloudConsole('/tmp/orca', 'home', openBrowser)).resolves.toEqual({
      status: 'opened',
      signedIn: true
    })
    expect(sessionFetch).toHaveBeenCalledWith(
      expect.stringContaining(CLOUD_CONSOLE_TICKET_PATH),
      expect.objectContaining({ method: 'POST', credentials: 'omit' })
    )
  })
})
