import { afterEach, expect, it, vi } from 'vitest'
import { installElectronProxyRequestGuard } from './electron-proxy-request-guard'
import { applyProxySettingsToSession, awaitProxySessionApplication } from './proxy-settings'

type RequestGuard = (details: object, answer: (response: Electron.CallbackResponse) => void) => void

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
    guard({}, (response) => responses.push(response))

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
