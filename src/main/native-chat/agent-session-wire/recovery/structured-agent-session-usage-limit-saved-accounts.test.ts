import { expect, it, vi } from 'vitest'
import type { LegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isOptionalAgentSessionLaunchedAccount } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import { StructuredAgentSessionUsageLimitContinue } from './structured-agent-session-usage-limit-continue'
import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'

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

it('notifies setUsageLimitedProviders when open Antigravity usage-limit cuts appear, clear, close, or dispose', async () => {
  const providerSets: string[][] = []
  let openIds = ['chat-ag']
  let currentCut: ReturnType<typeof cut> | null = cut('turn-1', 3)
  let accountChanged: (() => void) | undefined
  let selected = 'auth:oauth-personal'
  const published: string[] = []
  const record = {
    ...chat(3, 'auth:oauth-personal'),
    location: { wslDistro: null, executionHostId: 'host-1', workspaceId: 'ws-1' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies the exact fields StructuredAgentSessionUsageLimitContinue reads
  const deps = {
    host: {
      store: {
        hostId: 'host-1',
        getRecord: (id: string) => (id === 'chat-ag' ? record : null),
        listVisibleSessionIds: () => openIds,
        listBackgroundSessionIds: () => [],
        isSessionTabVisible: (id: string) => openIds.includes(id),
        isSessionInBackground: () => false
      },
      logger: { warn: vi.fn() },
      usageLimitAutoContinue: {
        isEnabled: () => false,
        subscribe: () => () => {},
        isWorkspaceAsleep: () => false,
        accountWitness: () => selected,
        launchAccountId: () => selected,
        subscribeAccounts: (listener: () => void) => {
          accountChanged = listener
          return () => {
            accountChanged = undefined
          }
        },
        setUsageLimitedProviders: (providers: ReadonlySet<string>) => {
          providerSets.push([...providers].sort())
        }
      }
    },
    sessions: new Map([['chat-ag', {}]]),
    readLoadedCut: async (id: string) =>
      id === 'chat-ag' && currentCut ? { ...currentCut, chain: 0 } : null,
    readSavedCut: async () => null,
    serialize: async <T>(_id: string, task: () => Promise<T>) => task(),
    send: vi.fn(),
    publish: (id: string) => published.push(id),
    now: () => SWITCHED
  } as unknown as UsageLimitContinueDeps

  const controller = new StructuredAgentSessionUsageLimitContinue(deps)
  controller.start()
  try {
    // Immediate readState on a new cut activates the Antigravity login watcher before the 10s sweep.
    controller.readState('chat-ag', { ...currentCut, chain: 0 })
    expect(providerSets).toEqual([['antigravity']])

    // Switching direct login triggers an immediate tick and publishes continueAt === SWITCHED.
    selected = 'auth:oauth-personal:login:1'
    accountChanged?.()
    await vi.waitFor(() => expect(published).toContain('chat-ag'))
    expect(controller.readState('chat-ag', { ...currentCut, chain: 0 })?.continueAt).toBe(SWITCHED)

    // Clearing the cut releases the watcher immediately.
    currentCut = null
    controller.readState('chat-ag', null)
    expect(providerSets).toEqual([['antigravity'], []])

    // Re-entering a cut and closing the chat releases the watcher on retainShown.
    currentCut = cut('turn-2', 3)
    controller.readState('chat-ag', { ...currentCut, chain: 0 })
    expect(providerSets).toEqual([['antigravity'], [], ['antigravity']])
    openIds = []
    await controller.tick()
    expect(providerSets).toEqual([['antigravity'], [], ['antigravity'], []])

    // Dispose releases any active watcher.
    openIds = ['chat-ag']
    controller.readState('chat-ag', { ...currentCut, chain: 0 })
    expect(providerSets.at(-1)).toEqual(['antigravity'])
  } finally {
    controller.dispose()
  }
  expect(providerSets.at(-1)).toEqual([])
})
