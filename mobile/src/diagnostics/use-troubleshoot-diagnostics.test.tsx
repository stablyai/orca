import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', Version: '18.0' }
}))

vi.mock('../host-catalog/host-store', () => ({
  loadHosts: vi.fn(async () => []),
  loadHostCatalog: vi.fn(async () => [])
}))

vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))

import { useTroubleshootDiagnostics } from './use-troubleshoot-diagnostics'

function makeResponse(
  body: string,
  init: { status: number; url?: string; redirected?: boolean; contentType?: string }
): Response {
  const headers = new Headers(init.contentType ? { 'content-type': init.contentType } : undefined)
  const resp = new Response(body, { status: init.status, headers })
  if (init.url !== undefined) {
    Object.defineProperty(resp, 'url', { value: init.url })
  }
  if (init.redirected !== undefined) {
    Object.defineProperty(resp, 'redirected', { value: init.redirected })
  }
  return resp
}

let diagnostics: ReturnType<typeof useTroubleshootDiagnostics>
let renderer: ReactTestRenderer | undefined

function Harness() {
  diagnostics = useTroubleshootDiagnostics()
  return null
}

type FetchStub = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

async function runInternetCheck(fetchImpl: FetchStub) {
  vi.stubGlobal('fetch', fetchImpl)
  await act(async () => {
    renderer = create(createElement(Harness))
  })
  await act(async () => {
    await diagnostics.runDiagnostics()
  })
  return diagnostics.checks.find((check) => check.label === 'Internet')
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('useTroubleshootDiagnostics internet check', () => {
  it('probes orca.dev instead of dns.google and passes on a genuine 200 robots.txt response', async () => {
    const fetchMock = vi.fn<FetchStub>(async () =>
      makeResponse('User-Agent: *\nAllow: /\n', {
        status: 200,
        url: 'https://orca.dev/robots.txt',
        redirected: false,
        contentType: 'text/plain'
      })
    )

    const result = await runInternetCheck(fetchMock)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://orca.dev/robots.txt')
    expect(init?.redirect).toBe('manual')
    expect(result?.status).toBe('pass')
  })

  it('rejects a captive portal redirect that lands on a 200 page on another origin', async () => {
    const fetchMock = vi.fn<FetchStub>(async () =>
      makeResponse('<html><body>Sign in to Wi-Fi</body></html>', {
        status: 200,
        // React Native XMLHttpRequest follows redirects without setting resp.redirected.
        url: 'https://portal.hotel.example/login',
        redirected: false,
        contentType: 'text/html; charset=utf-8'
      })
    )

    const result = await runInternetCheck(fetchMock)

    expect(result?.status).toBe('warn')
  })

  it('rejects an in-place 200 HTML or plain-text blocked page on the probe URL', async () => {
    const htmlBlock = await runInternetCheck(
      vi.fn<FetchStub>(async () =>
        makeResponse('<html><title>Access Blocked</title></html>', {
          status: 200,
          url: 'https://orca.dev/robots.txt',
          redirected: false,
          contentType: 'text/html; charset=utf-8'
        })
      )
    )
    expect(htmlBlock?.status).toBe('warn')

    act(() => renderer?.unmount())
    renderer = undefined

    const textBlock = await runInternetCheck(
      vi.fn<FetchStub>(async () =>
        makeResponse('Blocked by corporate firewall', {
          status: 200,
          url: 'https://orca.dev/robots.txt',
          redirected: false,
          contentType: 'text/plain'
        })
      )
    )
    expect(textBlock?.status).toBe('warn')
  })
})
