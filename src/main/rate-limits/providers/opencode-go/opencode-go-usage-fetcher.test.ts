import { expect, it, vi } from 'vitest'
import { fetchOpenCodeGoRateLimits } from './opencode-go-usage-fetcher'
import { createOpenCodeRequestSession } from './opencode-go-request-session'

vi.mock('./opencode-go-request-session', () => ({
  OPENCODE_BASE_URL: 'https://opencode.ai',
  createOpenCodeRequestSession: vi.fn(),
  clearOpenCodeSessionCookies: async () => {}
}))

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
  const session = {
    fetch: async (url: string) => (url.endsWith('/billing/status') ? billing.promise : status)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- Only Session.fetch is used in this path.
  vi.mocked(createOpenCodeRequestSession).mockResolvedValue(
    session as unknown as Awaited<ReturnType<typeof createOpenCodeRequestSession>>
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
