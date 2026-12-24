import { expect, it, vi } from 'vitest'
import type * as FileSystem from 'node:fs/promises'
import { CLAUDE_MANAGED_RUNTIME } from './claude-managed-runtime'

const { readSettings, fetchRelease } = vi.hoisted(() => ({
  readSettings: vi.fn<() => Promise<string>>(),
  fetchRelease: vi.fn<() => Promise<Response>>()
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof FileSystem>()),
  readFile: readSettings
}))

vi.mock('../../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: fetchRelease })
}))

it('shares pending channel-file reads across cancelled release lookups', async () => {
  const settings = Promise.withResolvers<string>()
  readSettings.mockReturnValue(settings.promise)
  fetchRelease.mockImplementation(async () => new Response(null, { status: 503 }))

  try {
    for (let attempt = 1; attempt <= 1_000; attempt += 1) {
      const controller = new AbortController()
      const lookup = CLAUDE_MANAGED_RUNTIME.refreshPin?.(controller.signal)
      controller.abort()
      await expect(lookup).rejects.toMatchObject({ name: 'AbortError' })
      if (attempt === 100 || attempt === 1_000) {
        expect(readSettings).toHaveBeenCalledTimes(2)
      }
    }

    expect(fetchRelease).not.toHaveBeenCalled()
    const successor = CLAUDE_MANAGED_RUNTIME.refreshPin?.()
    settings.resolve('{"autoUpdatesChannel":"stable"}')
    await expect(successor).rejects.toThrow('Claude release lookup failed (503)')
    expect(fetchRelease).toHaveBeenCalledExactlyOnceWith(
      'https://downloads.claude.ai/claude-code-releases/stable',
      { signal: expect.any(AbortSignal) }
    )
  } finally {
    settings.resolve('{}')
  }
})
