import { expect, it, vi } from 'vitest'
import { isAutomaticSwitchingOn } from '#shared/settings/automatic-account-switching'
import { continuesAfterUsageLimit } from '#shared/native-chat/settings/native-chat-usage-limit-auto-continue'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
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

it.each([10, 100])(
  'wakes zero disposition listeners on the first pass of %i open chats without a limit',
  async (count) => {
    const ids = Array.from({ length: count }, (_, i) => `chat-${i}`)
    const now = 1_800_000_000_000
    const ctrl = new StructuredAgentSessionUsageLimitContinue({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep reads only open chat IDs, records, and auto-continue flags.
      host: {
        store: {
          hostId: 'local',
          getRecord: (id: string) => ({
            sessionId: id,
            provider: 'codex',
            location: { executionHostId: 'local', workspaceId: 'w', wslDistro: null },
            lease: { runtimeFence: 1 }
          }),
          listVisibleSessionIds: () => ids,
          listBackgroundSessionIds: () => [],
          isSessionTabVisible: () => true,
          isSessionInBackground: () => false
        },
        usageLimitAutoContinue: {
          isEnabled: () => true,
          isWorkspaceAsleep: () => false
        },
        logger: { warn: () => {}, error: () => {} }
      } as unknown as UsageLimitSweepDeps['host'],
      sessions: new Map(ids.map((id) => [id, {}])),
      readLoadedCut: async () => null,
      readSavedCut: async () => null,
      serialize: async (_id, run) => run(),
      send: vi.fn<UsageLimitSweepDeps['send']>(),
      publish: () => {},
      now: () => now
    })
    let wakes = 0
    ctrl.onDispositionChange(() => {
      wakes += 1
    })
    try {
      await ctrl.tick()
      expect(wakes).toBe(0)
      await ctrl.tick()
      expect(wakes).toBe(0)
    } finally {
      ctrl.dispose()
    }
  }
)
