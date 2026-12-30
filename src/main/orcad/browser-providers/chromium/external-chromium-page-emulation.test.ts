import { describe, expect, it, vi } from 'vitest'
import type { ExternalChromiumPageCdpSession } from './external-chromium-page-cdp'
import { ExternalChromiumPageEmulation } from './external-chromium-page-emulation'

type SentCommand = { method: string; params: Record<string, unknown> }

function createFakeCdpSession(
  targetId: string,
  sendImpl?: (method: string, params: Record<string, unknown>) => Promise<unknown>
) {
  let open = true
  const sent: SentCommand[] = []
  let closeCount = 0
  const session: ExternalChromiumPageCdpSession = {
    targetId,
    isOpen: () => open,
    close: vi.fn(() => {
      open = false
      closeCount += 1
    }),
    send: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      sent.push({ method, params })
      if (sendImpl) {
        return sendImpl(method, params)
      }
      return {}
    })
  }
  return {
    session,
    sent,
    closeCount: () => closeCount,
    drop: () => {
      open = false
    }
  }
}

describe('ExternalChromiumPageEmulation', () => {
  it('keeps persistent per-page CDP sessions open, composes media features, and closes only when all overrides reset', async () => {
    const created: ReturnType<typeof createFakeCdpSession>[] = []
    const emulation = new ExternalChromiumPageEmulation(async (_session, _browser, pageId) => {
      const fake = createFakeCdpSession(`target-${pageId}`)
      created.push(fake)
      return fake.session
    })

    const stubSession = { run: vi.fn(), runSteps: vi.fn() }
    const stubBrowser = { readTabs: vi.fn(async () => []) }

    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { colorScheme: 'dark' })
    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { forcedColors: 'active' })
    await emulation.setTimezone(stubSession, stubBrowser, 'tab-1', {
      timezone: 'America/Los_Angeles'
    })
    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { forcedColors: 'reset' })

    expect(created).toHaveLength(1)
    expect(created[0].session.isOpen()).toBe(true)

    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { reset: true })
    // Timezone is still active, so the persistent CDP session stays open.
    expect(created[0].session.isOpen()).toBe(true)

    await emulation.setTimezone(stubSession, stubBrowser, 'tab-1', { reset: true })
    // Both media and timezone are now cleared, so the persistent session closes cleanly.
    expect(created[0].session.isOpen()).toBe(false)
    expect(created[0].closeCount()).toBe(1)

    expect(created[0].sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'forced-colors', value: 'active' }
          ]
        }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: '' }
      }
    ])
  })

  it('rejects invalid timezones, surfaces CDP errors without mutating state, isolates pages, and reapplies after disconnect', async () => {
    const sessionsByPage = new Map<string, ReturnType<typeof createFakeCdpSession>[]>()
    let failNextTimezone = false
    const emulation = new ExternalChromiumPageEmulation(async (_session, _browser, pageId) => {
      const fake = createFakeCdpSession(`target-${pageId}`, async (method) => {
        if (method === 'Emulation.setTimezoneOverride' && failNextTimezone) {
          failNextTimezone = false
          throw new Error('Timezone override failed')
        }
        return {}
      })
      const list = sessionsByPage.get(pageId) ?? []
      list.push(fake)
      sessionsByPage.set(pageId, list)
      return fake.session
    })

    const stubSession = { run: vi.fn(), runSteps: vi.fn() }
    const stubBrowser = { readTabs: vi.fn(async () => []) }

    await expect(
      emulation.setTimezone(stubSession, stubBrowser, 'tab-1', { timezone: 'Invalid/Zone' })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(sessionsByPage.size).toBe(0)

    failNextTimezone = true
    await expect(
      emulation.setTimezone(stubSession, stubBrowser, 'tab-1', { timezone: 'Asia/Tokyo' })
    ).rejects.toThrow('Timezone override failed')
    // Failed first write must close its newly opened session and not leak state.
    expect(sessionsByPage.get('tab-1')?.[0].session.isOpen()).toBe(false)

    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { forcedColors: 'active' })
    await emulation.setTimezone(stubSession, stubBrowser, 'tab-1', {
      timezone: 'America/Los_Angeles'
    })
    await emulation.setTimezone(stubSession, stubBrowser, 'tab-2', { timezone: 'UTC' })

    // Simulate a dropped socket on tab-1 before reload/navigation -> reapplies both overrides.
    const tab1Sessions = sessionsByPage.get('tab-1')!
    tab1Sessions.at(-1)!.drop()
    await emulation.reapplyIfDisconnected(stubSession, stubBrowser, 'tab-1')
    const reconnected = sessionsByPage.get('tab-1')!.at(-1)!
    expect(reconnected.sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'forced-colors', value: 'active' }] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      }
    ])

    // Closing tab-1 closes only tab-1's session; tab-2 remains active.
    emulation.deletePage('tab-1')
    expect(reconnected.session.isOpen()).toBe(false)
    expect(sessionsByPage.get('tab-2')?.[0].session.isOpen()).toBe(true)

    emulation.clear()
    expect(sessionsByPage.get('tab-2')?.[0].session.isOpen()).toBe(false)
  })
})
