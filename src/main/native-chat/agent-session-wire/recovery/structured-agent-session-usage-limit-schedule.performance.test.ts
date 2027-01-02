import { expect, it, onTestFinished, vi } from 'vitest'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { continuesAfterUsageLimit } from '#shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { manualPickChat } from '../host/testing/structured-agent-session-usage-limit-manual-pick-chat.test-fixture'
import { reading } from '../host/testing/structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import {
  subscribeUsageLimitSettings,
  UsageLimitSweepSchedule
} from './structured-agent-session-usage-limit-schedule'

// #87579: wake waiting workers immediately without sweeping unrelated providers.
it.each([
  [10, 2, 4],
  [100, 20, 40]
])('scopes setting changes across %i open chats', async (count, one, two) => {
  const ids = Array.from({ length: count }, (_, i) => String(i))
  const providers = ['codex', 'claude', 'opencode2', 'antigravity', 'devin']
  const settings = {
    automaticAccountSwitching: true,
    automaticAccountSwitchingByProvider: { codex: true, opencode: true },
    nativeChatAutoContinueAfterUsageLimit: false
  }
  let notify: () => void = () => {}
  let reads = 0
  const passes: string[][] = []
  const wakes: (string | undefined)[] = []
  const store = {
    listVisibleSessionIds: () => [],
    listBackgroundSessionIds: () => ids,
    getRecord: (id: string) => {
      reads++
      return { provider: providers[Number(id) % 5] }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the settings listener reads only open chat IDs, providers and these three preference methods.
  const deps = {
    host: {
      store,
      usageLimitAutoContinue: {
        isEnabled: (p?: string) => continuesAfterUsageLimit(settings, p),
        isAutomaticAccountSwitchingOn: (p?: string) => isAutomaticSwitchingOn(settings, p),
        subscribe: (listener: () => void) => {
          notify = listener
          return () => {}
        }
      }
    }
  } as unknown as UsageLimitSweepDeps
  const warn = (_: string, error: unknown) => {
    throw error
  }
  const schedule = new UsageLimitSweepSchedule({
    store: deps.host.store,
    warn,
    unopenedRoots: undefined,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a full pass calls readUnread and no recovered IDs are queued.
    cold: { readUnread: async () => {} } as unknown as ConstructorParameters<
      typeof UsageLimitSweepSchedule
    >[0]['cold'],
    retainShown: () => {},
    isSessionCachedOrLoaded: () => true,
    sweep: async (candidates) => {
      passes.push([...candidates])
      return undefined
    }
  })
  const stop = subscribeUsageLimitSettings(
    deps,
    schedule,
    new Set([(id?: string) => wakes.push(id)]),
    async () => {},
    warn
  )
  const change = async () => {
    reads = 0
    notify()
    await new Promise<void>((resolve) => setImmediate(resolve))
    return { reads, passes: passes.splice(0), wakes: wakes.splice(0) }
  }
  expect(await change()).toEqual({ reads: 0, passes: [], wakes: [] })
  settings.automaticAccountSwitchingByProvider.codex = false
  const codex = ids.filter((_, i) => i % 5 === 0)
  expect(codex).toHaveLength(one)
  expect(await change()).toEqual({ reads: count, passes: [codex], wakes: codex })
  settings.automaticAccountSwitchingByProvider.opencode = false
  await change()
  settings.nativeChatAutoContinueAfterUsageLimit = true
  const both = ids.filter((_, i) => i % 5 === 0 || i % 5 === 2)
  expect(both).toHaveLength(two)
  expect(await change()).toEqual({ reads: count, passes: [both], wakes: both })
  settings.automaticAccountSwitchingByProvider.codex = true
  settings.automaticAccountSwitching = false
  expect(await change()).toEqual({ reads: 0, passes: [ids], wakes: [] })
  settings.automaticAccountSwitchingByProvider.codex = false
  settings.automaticAccountSwitchingByProvider.opencode = true
  settings.automaticAccountSwitching = true
  settings.nativeChatAutoContinueAfterUsageLimit = false
  expect(await change()).toEqual({ reads: count, passes: [codex], wakes: codex })
  stop?.()
  schedule.dispose()
})

// #98893: the first sweep must not wake chats without a usage limit.
it('wakes no unlimited chat on the first pass', async () => {
  onTestFinished(() => void vi.useRealTimers())
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const sessionId = 'unlimited-chat'
  const rig = await createQueuedMessageTestRig({ sessionId })
  try {
    await rig.host.tabs.setSessionTabVisibility(sessionId, true)
    let wakes = 0
    rig.host.usageLimitContinue.onDispositionChange(() => {
      wakes++
    })
    await rig.host.usageLimitContinue.tick()
    expect(wakes).toBe(0)
  } finally {
    await rig.dispose()
  }
})

// #98737: a picked account that already shows room must not scan saved accounts for a label.
it('looks up no picked account when the moved account already shows room', async () => {
  const hour = 60 * 60_000
  const chat = await manualPickChat({ reset: NOW + 48 * hour })
  const auto = chat.host.deps.usageLimitAutoContinue!
  const pickedSpy = vi.spyOn(auto, 'pickedAccount')
  const room = reading(10, NOW + 3_000, NOW + 90 * hour)
  await chat.pickB(2_000)
  pickedSpy.mockClear()
  await chat.pass(3_000, room)
  await chat.pass(13_000, room)
  expect(chat.host.readStatusSummary(SESSION)?.usageLimitPick).toBeUndefined()
  expect(pickedSpy).toHaveBeenCalledTimes(0)
})
