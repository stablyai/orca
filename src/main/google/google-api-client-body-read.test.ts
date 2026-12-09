import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { saveGoogleAccount } = await import('./google-credential-store')
const { googleApi } = await import('./google-api-client')

const NOW = 1_800_000_000_000
const EMAIL = 'reader@example.com'
const UNREACHABLE = "Couldn't reach Google. Try again in a moment."

// fetch resolves on headers; the request timeout or a reset can still end the body mid-read.
function bodyThatBreaks(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"id":'))
    },
    pull(controller) {
      controller.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    }
  })
}

beforeEach(async () => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-api-body-read-'))
  await saveGoogleAccount({
    email: EMAIL,
    client: { clientId: 'id', clientSecret: 'secret' },
    refreshToken: 'refresh',
    accessToken: 'access',
    expiresAt: NOW + 3_600_000,
    grantedScopes: [],
    status: 'connected',
    services: [],
    connectedAt: NOW
  })
})

afterEach(() => rmSync(home.dir, { recursive: true, force: true }))

it('tells only a write whose answer was cut off not to retry blindly', async () => {
  const api = await googleApi(EMAIL, {
    now: () => NOW,
    http: async () => new Response(bodyThatBreaks(), { status: 200 })
  })
  const echo = (body: unknown) => body
  const freeBusy = 'https://www.googleapis.com/calendar/v3/freeBusy'

  await expect(api.send('calendar', { method: 'POST', url: freeBusy }, echo)).rejects.toThrow(
    'Google made the change, but its answer was cut off. Check the result before trying again.'
  )
  await expect(
    api.send('calendar', { method: 'POST', url: freeBusy, lookup: true }, echo)
  ).rejects.toThrow(UNREACHABLE)
  await expect(api.get('calendar', freeBusy, echo)).rejects.toThrow(UNREACHABLE)
})
