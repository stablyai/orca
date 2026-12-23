import { afterEach, expect, it, vi } from 'vitest'
import { installElectronProxyRequestGuard } from './electron-proxy-request-guard'
import { applyProxySettingsToSession, awaitProxySessionApplication } from './proxy-settings'

type RequestGuard = (
  details: { url: string },
  answer: (response: Electron.CallbackResponse) => void
) => void

afterEach(() => {
  vi.useRealTimers()
})

it.each([
  ['resolve', 'fulfilled', {}],
  ['reject', 'rejected', { cancel: true }]
] as const)(
  'holds a request through a proxy edit queued as DIRECT settles (%s)',
  async (settle, status, expected) => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const applying = Promise.withResolvers<void>()
    let guard!: RequestGuard
    const session = {
      resolveProxy: async () => 'DIRECT',
      setProxy: () => {
        started.resolve()
        return applying.promise
      },
      webRequest: {
        onBeforeRequest: (listener: RequestGuard) => {
          guard = listener
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only uses the proxy and webRequest surfaces above.
    installElectronProxyRequestGuard(session as unknown as Electron.Session)

    const direct = applyProxySettingsToSession(session, {}, { env: {} })
    const edit = awaitProxySessionApplication(session).then(() =>
      applyProxySettingsToSession(session, { httpProxyUrl: 'http://proxy.test:8080' })
    )
    const responses: Electron.CallbackResponse[] = []
    guard({ url: 'https://example.test/' }, (response) => responses.push(response))

    await direct
    await started.promise
    expect(responses).toEqual([])
    const result = Promise.allSettled([edit])
    applying[settle]()
    await vi.runAllTimersAsync()
    const [outcome] = await result
    expect(outcome.status).toBe(status)
    expect(responses).toEqual([expected])
  }
)

it('lets the app page through while policy is pending and after it fails', async () => {
  vi.useFakeTimers()
  let guard!: RequestGuard
  const session = {
    resolveProxy: () => new Promise<string>(() => {}),
    setProxy: vi.fn(async () => {}),
    webRequest: {
      onBeforeRequest: (listener: RequestGuard) => {
        guard = listener
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only uses the proxy and webRequest surfaces above.
  installElectronProxyRequestGuard(session as unknown as Electron.Session)

  const applying = applyProxySettingsToSession(
    session,
    {},
    { env: { HTTPS_PROXY: 'http://proxy.test:8080' } }
  )
  const result = Promise.allSettled([applying])

  const fileResponses: Electron.CallbackResponse[] = []
  const httpsResponses: Electron.CallbackResponse[] = []
  guard({ url: 'file:///app/index.html' }, (response) => fileResponses.push(response))
  guard({ url: 'https://example.test/' }, (response) => httpsResponses.push(response))

  expect(fileResponses).toEqual([{}])
  expect(httpsResponses).toEqual([])

  await vi.advanceTimersByTimeAsync(10_000)
  const [outcome] = await result
  expect(outcome.status).toBe('rejected')
  expect(httpsResponses).toEqual([{ cancel: true }])

  guard({ url: 'file:///app/index.html' }, (response) => fileResponses.push(response))
  expect(fileResponses).toEqual([{}, {}])
})

it('refuses a chat address preview URL that no live grant issued', () => {
  let guard!: RequestGuard
  const session = {
    webRequest: {
      onBeforeRequest: (listener: RequestGuard) => {
        guard = listener
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a non-proxied request reaches only webRequest.
  installElectronProxyRequestGuard(session as unknown as Electron.Session)

  const responses: Electron.CallbackResponse[] = []
  guard({ url: 'orca-chat-preview://resource/forged' }, (response) => responses.push(response))
  expect(responses).toEqual([{ cancel: true }])
})

it('a stalled system lookup settles as system policy', async () => {
  vi.useFakeTimers()
  let guard!: RequestGuard
  const setProxy = vi.fn(async () => {})
  const session = {
    resolveProxy: () => new Promise<string>(() => {}),
    setProxy,
    webRequest: {
      onBeforeRequest: (listener: RequestGuard) => {
        guard = listener
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only uses the proxy and webRequest surfaces above.
  installElectronProxyRequestGuard(session as unknown as Electron.Session)

  const applying = applyProxySettingsToSession(session, {}, { env: {} })
  const responses: Electron.CallbackResponse[] = []
  guard({ url: 'https://example.test/' }, (response) => responses.push(response))
  expect(responses).toEqual([])

  await vi.advanceTimersByTimeAsync(3_000)
  expect(responses).toEqual([{}])
  expect(await applying).toEqual({ source: 'system' })
  expect(setProxy).not.toHaveBeenCalled()
})
