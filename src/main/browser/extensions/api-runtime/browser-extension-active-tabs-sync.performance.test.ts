/**
 * Perf contract guarding STA-32249 (follow-up to PR #76772):
 * - Unsubscribed extension workers must receive zero active-tab snapshots on connect or tab switch.
 * - Sessions with no active-tab subscribers must skip reading active tab ids during tab switches.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_EXTENSION_API_EVENTS_URL } from '../../../../shared/browser/extensions/browser-extension-worker-api'

vi.mock('electron', () => ({
  MessageChannelMain: class {
    port1 = { once: vi.fn(), removeListener: vi.fn(), start: vi.fn(), close: vi.fn() }
    port2 = { close: vi.fn() }
  },
  webFrameMain: {
    fromId: () => null
  }
}))

import {
  ensureHostSessionState,
  forgetHostSession,
  setBrowserExtensionActiveTabsReader,
  syncBrowserExtensionActiveTabs
} from './browser-extension-contexts'
import { handleBrowserExtensionWorkerRequest } from './browser-extension-worker-api-host'
import {
  createWorkerStreamCollector,
  makeWorkerProtocolRequest,
  makeWorkerTestSession
} from './browser-extension-active-tabs-sync.test-support'

describe('browser-extension active-tab snapshot fanout performance contract (STA-32249)', () => {
  const createdSessions: Electron.Session[] = []

  afterEach(() => {
    for (const sess of createdSessions.splice(0)) {
      forgetHostSession(sess)
    }
    setBrowserExtensionActiveTabsReader(null)
  })

  it('sends zero active-tab snapshots to unsubscribed workers and skips reading unsubscribed sessions', async () => {
    const extIds = ['a', 'b', 'c', 'd', 'e'].map((ch) => ch.repeat(32))
    const sessA = makeWorkerTestSession('profile-a', extIds)
    const sessB = makeWorkerTestSession('profile-b', extIds)
    createdSessions.push(sessA, sessB)

    const stateA = ensureHostSessionState(sessA, 'profile-a')
    const stateB = ensureHostSessionState(sessB, 'profile-b')

    let activeTabId = 1
    let readsA = 0
    let readsB = 0
    setBrowserExtensionActiveTabsReader((sess) => {
      if (sess === sessA) {
        readsA += 1
        return [activeTabId]
      }
      readsB += 1
      return []
    })

    const unsubscribedCollectors: ReturnType<typeof createWorkerStreamCollector>[] = []
    for (const extId of extIds) {
      const resA = await handleBrowserExtensionWorkerRequest(
        sessA,
        stateA,
        makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, extId)
      )
      expect(resA.status).toBe(200)
      unsubscribedCollectors.push(createWorkerStreamCollector(resA.body!))

      const resB = await handleBrowserExtensionWorkerRequest(
        sessB,
        stateB,
        makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, extId)
      )
      expect(resB.status).toBe(200)
      unsubscribedCollectors.push(createWorkerStreamCollector(resB.body!))
    }

    // 100 distinct tab switches with 0 subscribed workers across both sessions.
    for (let i = 1; i <= 100; i += 1) {
      activeTabId = 100 + i
      syncBrowserExtensionActiveTabs()
    }

    let unsubscribedLines = 0
    for (const collector of unsubscribedCollectors) {
      unsubscribedLines += (await collector.take()).length
    }
    expect(unsubscribedLines).toBe(0)
    expect(readsA).toBe(0)
    expect(readsB).toBe(0)

    // Subscribe 1 worker in session A; the other 4 workers in A and all 5 in B stay unsubscribed.
    const subscribedRes = await handleBrowserExtensionWorkerRequest(
      sessA,
      stateA,
      makeWorkerProtocolRequest(BROWSER_EXTENSION_API_EVENTS_URL, extIds[0], { activeTabs: true })
    )
    expect(subscribedRes.status).toBe(200)
    const subscribedCollector = createWorkerStreamCollector(subscribedRes.body!)

    // 100 more distinct tab switches: only the 1 subscribed worker receives updates, and session B is never read.
    for (let i = 1; i <= 100; i += 1) {
      activeTabId = 200 + i
      syncBrowserExtensionActiveTabs()
    }

    const subscribedLines = (await subscribedCollector.take()).length
    let trailingUnsubscribedLines = 0
    for (const collector of unsubscribedCollectors.slice(1)) {
      trailingUnsubscribedLines += (await collector.take()).length
    }

    // 1 initial snapshot on connect + 100 distinct tab switches = 101 lines.
    expect(subscribedLines).toBe(101)
    expect(trailingUnsubscribedLines).toBe(0)
    expect(readsA).toBe(101)
    expect(readsB).toBe(0)

    await subscribedCollector.cancel()
    for (const collector of unsubscribedCollectors) {
      await collector.cancel()
    }
  })
})
