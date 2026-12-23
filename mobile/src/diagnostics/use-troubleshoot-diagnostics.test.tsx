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

type FetchStub = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

function make200(url: string): Response {
  const resp = new Response('', { status: 200 })
  Object.defineProperty(resp, 'url', { value: url })
  return resp
}

let diagnostics: ReturnType<typeof useTroubleshootDiagnostics>
let renderer: ReactTestRenderer | undefined

function Harness() {
  diagnostics = useTroubleshootDiagnostics()
  return null
}

async function runInternetCheck(fetchImpl: FetchStub) {
  vi.stubGlobal('fetch', fetchImpl)
  await act(async () => {
    renderer = create(createElement(Harness))
  })
  await act(async () => {
    await diagnostics.runDiagnostics()
  })
  const check = diagnostics.checks.find((entry) => entry.label === 'Internet')
  act(() => renderer?.unmount())
  renderer = undefined
  return check
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('useTroubleshootDiagnostics internet check', () => {
  it('probes orca.dev, accepts 200 on orca.dev or a subdomain over HTTPS, and rejects other hosts', async () => {
    const fetchMock = vi.fn<FetchStub>(async () => make200('https://orca.dev/robots.txt'))
    const apex = await runInternetCheck(fetchMock)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('https://orca.dev/robots.txt')
    expect(apex?.status).toBe('pass')

    const subdomain = await runInternetCheck(
      vi.fn<FetchStub>(async () => make200('https://www.orca.dev/robots.txt'))
    )
    expect(subdomain?.status).toBe('pass')

    const captivePortal = await runInternetCheck(
      vi.fn<FetchStub>(async () => make200('https://portal.hotel.example/login'))
    )
    expect(captivePortal?.status).toBe('warn')

    const spoofedSuffix = await runInternetCheck(
      vi.fn<FetchStub>(async () => make200('https://evil-orca.dev/robots.txt'))
    )
    expect(spoofedSuffix?.status).toBe('warn')

    const insecureHttp = await runInternetCheck(
      vi.fn<FetchStub>(async () => make200('http://orca.dev/robots.txt'))
    )
    expect(insecureHttp?.status).toBe('warn')
  })
})
