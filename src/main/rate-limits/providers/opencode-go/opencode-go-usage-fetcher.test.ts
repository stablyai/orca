import { expect, it, vi } from 'vitest'
import { fetchOpenCodeGoRateLimits, normalizeCookieInput } from './opencode-go-usage-fetcher'

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }))

vi.mock('./opencode-go-request-session', () => ({
  OPENCODE_BASE_URL: 'https://opencode.ai',
  createOpenCodeRequestSession: async () => ({ fetch }),
  clearOpenCodeSessionCookies: async () => {}
}))

it('names a bare pasted token as the console session and keeps legacy seals as auth', () => {
  expect(normalizeCookieInput(' st_abc-1.2 ')).toBe('__Host-console_session=st_abc-1.2')
  expect(normalizeCookieInput('Fe26.2**seal*value')).toBe('auth=Fe26.2**seal*value')
  expect(normalizeCookieInput('auth=st_abc')).toBe('auth=st_abc')
})

it('finds the workspace with Go usage in the Console workspace list', async () => {
  const meter = { usedMicroCents: 12, limitMicroCents: 100 }
  fetch.mockImplementation(async (url: string, init: RequestInit) => {
    if (url === 'https://opencode.ai/console/api/orgs') {
      return new Response(
        JSON.stringify([
          { id: 'org_plain', name: 'Plain', avatarUrl: null, blocked: false },
          { id: 'org_go', name: 'Go', avatarUrl: null, blocked: false }
        ])
      )
    }
    if (url === 'https://opencode.ai/console/api/go/status') {
      const hasGo = new Headers(init.headers).get('x-org-id') === 'org_go'
      return new Response(
        JSON.stringify({ access: hasGo ? { meters: { fiveHour: meter, week: meter } } : null })
      )
    }
    return new Response(null, { status: 500 })
  })

  const usage = await fetchOpenCodeGoRateLimits('__Host-console_session=st_test')

  expect(usage).toMatchObject({ status: 'ok', session: { usedPercent: 12 } })
})

it('discards parsed usage when the caller cancels while optional billing is still pending', async () => {
  const controller = new AbortController()
  const parsedStatus = Promise.withResolvers<void>()
  const billing = Promise.withResolvers<Response>()
  const meter = { usedMicroCents: 12, limitMicroCents: 100 }
  const status = new Response(
    JSON.stringify({ access: { meters: { fiveHour: meter, week: meter } } })
  )
  const text = status.text.bind(status)
  vi.spyOn(status, 'text').mockImplementation(async () => {
    queueMicrotask(parsedStatus.resolve)
    return text()
  })
  fetch.mockImplementation(async (url: string) =>
    url.endsWith('/billing/status') ? billing.promise : status
  )

  const usage = fetchOpenCodeGoRateLimits('auth=test', 'org_test', undefined, controller.signal)
  await parsedStatus.promise
  controller.abort()
  billing.resolve(new Response(null, { status: 500 }))
  expect(await usage).toMatchObject({
    status: 'unavailable',
    error: 'OpenCode Go usage request cancelled',
    session: null
  })
})
