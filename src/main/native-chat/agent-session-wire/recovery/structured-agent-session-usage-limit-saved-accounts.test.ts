import { afterEach, expect, it, vi } from 'vitest'
import type { LegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isOptionalAgentSessionLaunchedAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import {
  noteAgyDirectLoginChanged,
  resetAgyDirectLoginRevisionForTesting
} from '../../../antigravity/agy-direct-login-revision'
import { agyUsageLimitAccounts } from '../../../antigravity/agy-usage-limit-accounts'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'

afterEach(() => {
  resetAgyDirectLoginRevisionForTesting()
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
})

// agy keeps every saved account in one home; only the record's saved account tells them apart.
const HOME: LegacyAgentSessionAccountHome = { variable: 'GEMINI_HOME', path: '/home/u/.gemini' }
const ENDED = 1_000_000
const RESETS = ENDED + 3 * 3_600_000
const SWITCHED = ENDED + 60_000

function chat(fence: number, launchedOn: string) {
  // The record as it reads back from disk after a restart.
  const launchedAccount: unknown = JSON.parse(
    JSON.stringify({ fence, accountHome: HOME, accountId: launchedOn })
  )
  expect(isOptionalAgentSessionLaunchedAccount(launchedAccount)).toBe(true)
  return {
    provider: 'antigravity',
    location: { wslDistro: null },
    accountHome: HOME,
    launchedAccount,
    lease: { runtimeFence: fence }
  }
}

function host(records: Record<string, ReturnType<typeof chat>>, selected: () => string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only these fields
  return {
    store: { getRecord: (id: string) => records[id] },
    launchAccountHome: async () => null,
    usageLimitAutoContinue: {
      accountWitness: () => selected(),
      launchAccountId: () => selected(),
      accountLabel: (_provider: string, id: string) => `${id}@example.com`
    }
  } as unknown as Parameters<UsageLimitAccountHolds['attribute']>[1]
}

const cut = (turnItemId: string, fence: number, resetsAt = RESETS) => ({
  turnItemId,
  turnEndedAt: ENDED,
  resetsAt,
  fence
})

it('frees a chat at once when another saved account is selected, by the account its record kept', async () => {
  // A fresh hold, as after an Orca restart: only the record says the cut hit `work`.
  const holds = new UsageLimitAccountHolds()
  let selected = 'work'
  const records = { chat: chat(3, 'work') }
  await holds.attribute(
    'chat',
    host(records, () => selected),
    cut('turn-1', 3),
    SWITCHED - 1
  )
  expect(holds.verdict('chat', cut('turn-1', 3), SWITCHED).resetsAt).toBe(RESETS)

  selected = 'personal'
  await holds.attribute(
    'chat',
    host(records, () => selected),
    cut('turn-1', 3),
    SWITCHED
  )
  const verdict = holds.verdict('chat', cut('turn-1', 3), SWITCHED + 1)
  expect(verdict.resetsAt).toBe(SWITCHED)
  expect(verdict.limitedAccount).toBeUndefined()
  expect(holds.ready('chat', cut('turn-1', 3), SWITCHED + 20_000)).toBe(true)
})

it('waits for the account it moved to when that account is known to be out of quota too', async () => {
  const holds = new UsageLimitAccountHolds()
  const personalResets = ENDED + 5 * 3_600_000
  let selected = 'work'
  const records = { chat: chat(3, 'work'), other: chat(7, 'personal') }
  const pass = (now: number) =>
    Promise.all([
      holds.attribute(
        'chat',
        host(records, () => selected),
        cut('turn-1', 3),
        now
      ),
      holds.attribute(
        'other',
        host(records, () => selected),
        cut('turn-9', 7, personalResets),
        now
      )
    ])
  await pass(SWITCHED - 1)

  selected = 'personal'
  await pass(SWITCHED)
  const verdict = holds.verdict('chat', cut('turn-1', 3), SWITCHED + 1)
  expect(verdict.resetsAt).toBe(personalResets)
  expect(verdict.limitedAccount).toBe('personal@example.com')
  expect(holds.ready('chat', cut('turn-1', 3), SWITCHED + 20_000)).toBe(false)
})

it('keeps the cut reset while the agent that hit it has open work, then frees the chat', async () => {
  let open = true
  const holds = new UsageLimitAccountHolds(async () => open)
  let selected = 'work'
  const records = { chat: chat(3, 'work') }
  const pass = (now: number) =>
    holds.attribute(
      'chat',
      host(records, () => selected),
      cut('turn-1', 3),
      now
    )
  await pass(SWITCHED - 1)

  selected = 'personal'
  await pass(SWITCHED)
  expect(holds.verdict('chat', cut('turn-1', 3), SWITCHED + 1).resetsAt).toBe(RESETS)
  expect(holds.ready('chat', cut('turn-1', 3), SWITCHED + 20_000)).toBe(false)

  open = false
  await pass(SWITCHED + 30_000)
  expect(holds.verdict('chat', cut('turn-1', 3), SWITCHED + 30_001).resetsAt).toBe(
    SWITCHED + 30_000
  )
})

it('wires real agyUsageLimitAccounts through StructuredAgentSessionUsageLimitContinue: starts watcher only for blocked host cuts, releases on direct switch, and tears down watcher once freed', async () => {
  AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  const release = vi.fn()
  const followLoginChanges = vi.fn(() => ({ ready: Promise.resolve(), release }))
  const onDirectLoginChanged = vi.fn()
  const { witness, ...accounts } = agyUsageLimitAccounts(() => ({ method: 'oauth-personal' }), {
    onDirectLoginChanged,
    followLoginChanges
  })
  let now = SWITCHED
  let openIds = ['chat-ag', 'chat-wsl', 'chat-expired']
  let currentCut: ReturnType<typeof cut> | null = cut('turn-1', 3, RESETS)
  const published: string[] = []
  const hostRecord = {
    ...chat(3, 'auth:oauth-personal'),
    location: { wslDistro: null, executionHostId: 'host-1', workspaceId: 'ws-1' }
  }
  const wslRecord = {
    ...chat(3, 'auth:oauth-personal'),
    location: { wslDistro: 'Ubuntu', executionHostId: 'host-1', workspaceId: 'ws-1' }
  }
  const expiredRecord = {
    ...chat(3, 'auth:oauth-personal'),
    location: { wslDistro: null, executionHostId: 'host-1', workspaceId: 'ws-1' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the exact fields StructuredAgentSessionUsageLimitContinue reads
  const deps = {
    host: {
      store: {
        hostId: 'host-1',
        getRecord: (id: string) =>
          id === 'chat-ag'
            ? hostRecord
            : id === 'chat-wsl'
              ? wslRecord
              : id === 'chat-expired'
                ? expiredRecord
                : null,
        listVisibleSessionIds: () => openIds,
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: (id: string) => openIds.includes(id),
        isSessionInBackground: () => false
      },
      logger: { warn: vi.fn() },
      launchAccountHome: async () => null,
      usageLimitAutoContinue: {
        isEnabled: () => false,
        subscribe: () => () => {},
        isWorkspaceAsleep: () => false,
        ...accounts,
        accountWitness: witness
      }
    },
    sessions: new Map([
      ['chat-ag', {}],
      ['chat-wsl', {}],
      ['chat-expired', {}]
    ]),
    readLoadedCut: async (id: string) => {
      if (id === 'chat-ag' && currentCut) {
        return { ...currentCut, chain: 0 }
      }
      if (id === 'chat-wsl') {
        return { ...cut('turn-wsl', 3, RESETS), chain: 0 }
      }
      if (id === 'chat-expired') {
        return { ...cut('turn-exp', 3, SWITCHED - 1_000), chain: 0 }
      }
      return null
    },
    readSavedCut: async () => null,
    serialize: async <T>(_id: string, task: () => Promise<T>) => task(),
    send: vi.fn(),
    publish: (id: string) => published.push(id),
    now: () => now
  } as unknown as UsageLimitContinueDeps

  const controller = new StructuredAgentSessionUsageLimitContinue(deps)
  controller.start()
  try {
    // WSL and already-expired cuts never start the host login watcher.
    controller.readState('chat-wsl', { ...cut('turn-wsl', 3, RESETS), chain: 0 })
    controller.readState('chat-expired', { ...cut('turn-exp', 3, SWITCHED - 1_000), chain: 0 })
    expect(followLoginChanges).not.toHaveBeenCalled()

    // Actively blocked host Antigravity cut starts the watcher immediately.
    controller.readState('chat-ag', { ...currentCut, chain: 0 })
    expect(followLoginChanges).toHaveBeenCalledTimes(1)
    expect(release).not.toHaveBeenCalled()

    // External direct login switch restarts idle agy chats once, ticks immediately, publishes
    // continueAt === SWITCHED, and tears down the watcher because the cut is no longer blocked.
    noteAgyDirectLoginChanged()
    expect(onDirectLoginChanged).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(published).toContain('chat-ag'))
    expect(controller.readState('chat-ag', { ...currentCut, chain: 0 })?.continueAt).toBe(SWITCHED)
    expect(release).toHaveBeenCalledTimes(1)

    // Re-entering a new blocked cut re-attaches; closing the chat tears it down on retainShown.
    now = SWITCHED + 5_000
    currentCut = cut('turn-2', 3, RESETS)
    controller.readState('chat-ag', { ...currentCut, chain: 0 })
    expect(followLoginChanges).toHaveBeenCalledTimes(2)
    openIds = []
    await controller.tick()
    expect(release).toHaveBeenCalledTimes(2)
  } finally {
    controller.dispose()
  }
})

it.each([100, 1_000])('keeps a queued evidence wake scoped with %i open chats', async (size) => {
  const open = vi.fn(() => Array.from({ length: size }, (_, index) => String(index)))
  const blocked = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const apply = vi
    .fn()
    .mockImplementationOnce(async () => {
      started.resolve()
      await blocked.promise
    })
    .mockResolvedValue(undefined)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unloaded test chats use only the supplied host reads.
  const deps = {
    host: {
      store: { listVisibleSessionIds: open, listBackgroundSessionIds: () => [] },
      logger: { warn: vi.fn() }
    },
    sessions: new Map(),
    readSavedCut: async () => null,
    now: () => SWITCHED,
    beginAccountSwitch: () => ({ collect: () => {}, apply })
  } as unknown as UsageLimitSweepDeps
  const controller = new StructuredAgentSessionUsageLimitContinue(deps)
  const pass = controller.tick()
  try {
    await started.promise
    await controller.tick(true)
    blocked.resolve()
    await pass
    await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(2))
    expect(open).toHaveBeenCalledTimes(1)
  } finally {
    blocked.resolve()
    controller.dispose()
  }
})
