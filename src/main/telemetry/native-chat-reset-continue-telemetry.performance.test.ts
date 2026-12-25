import { expect, it, vi } from 'vitest'
import type { UsageLimitSweepDeps } from '../native-chat/agent-session-wire/recovery/structured-agent-session-host-background'
import { StructuredAgentSessionUsageLimitContinue } from '../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue'

vi.mock('./client', () => ({ track: vi.fn() }))

const NOW = 1_800_000_000_000
const RESET = NOW + 60_000

// Guards #81107: observing an unchanged cut twice per pass adds no identity encodes.
it.each([
  [100, 1700],
  [1000, 17000]
])(
  'keeps cut identity encodes at the main baseline for %i waiting chats',
  async (chats, baseline) => {
    const ids = Array.from({ length: chats }, (_, index) => `session-${index}`)
    const cut = { turnItemId: 'waiting-turn', resetsAt: RESET, turnEndedAt: NOW - 1, chain: 0 }
    const host = {
      store: {
        hostId: 'local',
        getRecord: (sessionId: string) => ({
          sessionId,
          provider: 'codex',
          location: { executionHostId: 'local', workspaceId: 'workspace', wslDistro: null },
          accountHome: { variable: 'CODEX_HOME', path: '/fixture/codex' },
          lease: { runtimeFence: 1 }
        }),
        listVisibleSessionIds: () => ids,
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: () => true,
        isSessionInBackground: () => false
      },
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: () => false,
        accountUsage: async () => ({
          scope: 'fixture',
          account: {
            key: 'fixture',
            refresh: () => false,
            read: () => ({
              provider: 'codex',
              status: 'ok',
              updatedAt: NOW,
              session: {
                usedPercent: 100,
                resetsAt: RESET,
                windowMinutes: 300,
                resetDescription: null
              },
              weekly: null,
              error: null
            })
          }
        })
      },
      logger: { warn: () => {}, error: () => {} }
    }
    const send = vi.fn<UsageLimitSweepDeps['send']>()
    const ctrl = new StructuredAgentSessionUsageLimitContinue({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the waiting sweep reads only these host fields.
      host: host as unknown as UsageLimitSweepDeps['host'],
      sessions: new Map(ids.map((id) => [id, {}])),
      readLoadedCut: async () => cut,
      readSavedCut: async () => cut,
      serialize: async (_id, run) => run(),
      send,
      publish: () => {},
      now: () => NOW
    })
    await ctrl.tick()

    const stringify = JSON.stringify
    let encodes = 0
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
      const encoded = stringify(value, ...args)
      if (encoded?.includes(cut.turnItemId)) {
        encodes += 1
      }
      return encoded
    })
    try {
      await ctrl.tick()
    } finally {
      spy.mockRestore()
      ctrl.dispose()
    }

    expect(send).not.toHaveBeenCalled()
    expect(encodes).toBe(baseline)
  }
)
