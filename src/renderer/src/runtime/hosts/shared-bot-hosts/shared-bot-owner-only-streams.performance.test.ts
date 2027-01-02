import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { subscribeOwnerAccounts } from '@/runtime/provider-accounts/observations/owner-accounts-stream'
import { observeManagedRuntimeInstall } from '../installation/managed-runtime-install-status'
import { offerTeamSharing } from './team-sharing-offered.test-fixture'

// Perf contract (#57091): both streams reopen after an error. A shared bot's computer answers neither, so while
// its chat was open they asked again every 5 and 30 seconds. A paired server of one's own is still asked again.

const SHARED = 'shared-bot-1'
const PAIRED = 'my-server'
const asked: string[] = []
let sharing: Awaited<ReturnType<typeof offerTeamSharing>>

beforeEach(async () => {
  vi.useFakeTimers()
  asked.length = 0
  const subscribe = async (
    { selector, method }: { selector: string; method: string },
    { onResponse }: { onResponse: (response: unknown) => void }
  ) => {
    asked.push(`${selector} ${method}`)
    onResponse({ id: '1', ok: false, error: { code: 'forbidden', message: 'no' } })
    return { unsubscribe: () => {} }
  }
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    dispatchEvent: () => true,
    api: { runtimeEnvironments: { subscribe } }
  })
  const share = { environmentId: SHARED, shareId: '1', botId: 'bot-1', botName: 'Scout' }
  sharing = await offerTeamSharing({
    hosts: [{ ...share, ownerName: 'Maya', link: 'live', holds: false, held: [] }],
    sharing: true
  })
})

afterEach(() => {
  sharing.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('never asks a shared bot’s computer for its owner’s accounts or installs, however long its chat is open', async () => {
  const release = [SHARED, PAIRED].flatMap((environmentId) => [
    subscribeOwnerAccounts(environmentId, () => {}),
    observeManagedRuntimeInstall({
      target: { kind: 'environment', environmentId },
      runtimeId: null,
      agent: 'claude'
    })
  ])
  await vi.advanceTimersByTimeAsync(62_000)
  release.forEach((stop) => stop())
  const count = (call: string): number => asked.filter((entry) => entry === call).length
  expect(count(`${SHARED} accounts.subscribe`)).toBe(0)
  expect(count(`${SHARED} managedRuntime.subscribe`)).toBe(0)
  expect(count(`${PAIRED} accounts.subscribe`)).toBe(13)
  expect(count(`${PAIRED} managedRuntime.subscribe`)).toBe(7)
})
