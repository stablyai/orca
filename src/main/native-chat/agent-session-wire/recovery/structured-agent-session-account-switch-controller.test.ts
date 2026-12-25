import { expect, it } from 'vitest'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { createAccountSwitchController } from './structured-agent-session-account-switch-controller'

it.each([
  { provider: 'claude', workers: 10, always: false },
  { provider: 'opencode2', workers: 1, always: false },
  { provider: 'claude', workers: 10, always: true }
] as const)(
  'settles the whole $provider batch after a resume save (continuous $always)',
  async ({ provider, workers, always }) => {
    const ids = Array.from({ length: workers }, (_, i) => String(i))
    const now = 1_800_000_000_000
    const cut = { turnItemId: 'turn', chain: 0, fence: 1, turnEndedAt: now, resetsAt: now + 60000 }
    const accountHome = {
      variable: provider === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'XDG_DATA_HOME',
      path: '/A'
    }
    let cursor = 0
    const moved: string[] = []
    const released: string[] = []
    const adapter: AutomaticSwitchAdapter = {
      provider: provider === 'opencode2' ? 'opencode' : provider,
      label: provider,
      after: () => 0,
      idle: () => true,
      stateKey: () => 'A',
      hasOtherAccount: () => true,
      switch: async ({ cuts, isCurrent, stop }) => {
        if (always || !cursor) {
          cursor++
        }
        if (!isCurrent(cuts.at(-1)!)) {
          return stop?.('person_or_newer_work')
        }
        moved.push(...cuts.map((c) => c.id))
        return { ...cuts[0], handled: cuts, movedTo: 'B' }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the adapter uses only the switch gates, record store and note writer in this fixture.
    const context = {
      now: () => now,
      conversation: async () => ({ journal: { appendItem: async () => {} } }),
      deps: {
        store: {
          hostId: 'local',
          getConversation: () => ({ currentFence: 1 }),
          isSessionTabVisible: () => true,
          getRecord: (id: string) => ({
            provider,
            location: { executionHostId: 'local', workspaceId: 'w', wslDistro: null },
            lease: { runtimeFence: 1 },
            accountHome,
            launchedAccount: { fence: 1, accountHome },
            providerHandleChain: [
              { handle: { nativeId: id, resumeCursor: id === ids.at(-1) ? String(cursor) : '0' } }
            ]
          })
        },
        usageLimitAutoContinue: {
          isEnabled: () => true,
          isAccountSwitchingEnabled: () => true,
          isWorkspaceAsleep: () => false,
          automaticSwitchAdapters: new Map([[provider, adapter]])
        }
      }
    } as unknown as StructuredAgentSessionMutationContext
    const controller = createAccountSwitchController(
      context,
      context,
      async () => cut,
      (id) => {
        released.push(id)
      }
    )
    const waits = ids.map((id) => {
      controller.holdsEnd(id, cut)
      return controller.awaitSwitch(id, cut.turnItemId)
    })
    const pass = async () => {
      const sweep = controller.begin(
        () => false,
        () => true
      )!
      ids.forEach((id) => sweep.collect(id, cut))
      return sweep.apply()
    }
    expect(await pass()).toBe(true)
    expect(released).toEqual([])
    expect(await pass()).toBe(!always)
    expect(moved).toEqual(always ? [] : ids)
    for (const id of moved) {
      expect(controller.isSwitchedPending(id, cut)).toBe(true)
      controller.confirmContinued(id, cut)
    }
    expect(await Promise.all(waits)).toEqual(ids.map(() => (always ? 'stays' : 'moved')))
    expect(released).toEqual(always ? ids : [])
  }
)
