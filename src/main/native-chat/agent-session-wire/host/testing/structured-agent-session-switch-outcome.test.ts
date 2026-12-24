import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { Store } from '../../../../persistence/loading-store/store'
import { initTelemetry, setOptIn, shutdownTelemetry } from '../../../../telemetry/client'
import { AGENT_SESSION_NOT_ATTACHED } from '../../operations/structured-agent-session-mutation-refusals'
import * as providerHandoff from '../../operations/structured-agent-session-provider-handoff'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  eventually,
  rigMessage
} from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

const sent = vi.hoisted(() => {
  Object.assign(globalThis, {
    ORCA_BUILD_IDENTITY: 'stable',
    ORCA_POSTHOG_WRITE_KEY: 'phc_test_key'
  })
  return { events: new Array<{ event: string; properties: Record<string, unknown> }>() }
})
vi.mock('posthog-node', () => ({
  PostHog: class {
    optedOut = false
    capture = (event: (typeof sent.events)[number]) => void sent.events.push(event)
    optOut = async () => void (this.optedOut = true)
    optIn = async () => void (this.optedOut = false)
    on = () => () => {}
    flush = async () => {}
    shutdown = async () => {}
  }
}))
vi.mock('../../../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', isPackaged: () => false }),
  hasAppEnvironment: () => true
}))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)
vi.mock('../../operations/structured-agent-session-provider-handoff', async (importOriginal) => {
  const actual = await importOriginal<typeof providerHandoff>()
  return {
    ...actual,
    buildStructuredAgentSessionProviderHandoffText: vi.fn(
      actual.buildStructuredAgentSessionProviderHandoffText
    )
  }
})

const DAY_MS = 86_400_000
const DESKTOP = { ...QUEUED_RIG_CALLER, userClient: 'desktop' as const }
const realNow = Date.now
let day = 20_900
let rig: QueuedMessageTestRig
let settings: GlobalSettings
let accountLookupFails = false

function startTelemetry(
  installId = '01111111-1111-4111-8111-111111111111',
  chatMessageSentDays = {},
  init = initTelemetry
) {
  settings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: true,
      installId,
      existedBeforeTelemetryRelease: false,
      chatMessageSentDays
    }
  }
  const store: Pick<Store, 'getActivityBarPosition' | 'getSettings' | 'updateSettings'> = {
    getActivityBarPosition: () => 'side',
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => (settings = { ...settings, ...patch })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub implements the Store methods used by the client.
  init(store as unknown as Store, (start) => {
    start()
    return () => {}
  })
}

beforeEach(async () => {
  for (const name of [
    'ORCA_TELEMETRY_DISABLED',
    'DO_NOT_TRACK',
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'CIRCLECI',
    'TRAVIS',
    'BUILDKITE',
    'JENKINS_URL',
    'TEAMCITY_VERSION'
  ]) {
    vi.stubEnv(name, '')
  }
  day += 10
  const startedAt = realNow()
  vi.spyOn(Date, 'now').mockImplementation(() => day * DAY_MS + realNow() - startedAt)
  sent.events.length = 0
  startTelemetry()
  accountLookupFails = false
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async (agent) => {
        if (accountLookupFails) {
          throw new Error('lookup failed')
        }
        return agent === 'codex'
          ? { variable: 'CODEX_HOME', path: '/private-fixture/codex' }
          : { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
      }
    }
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rig.dispose()
  await shutdownTelemetry()
  vi.unstubAllEnvs()
})

const results = () =>
  sent.events
    .filter(({ event }) => event === 'native_chat_switch_outcome')
    .map(({ properties }) => properties.result)

/** Any client's send with a pick, through the host as the RPC calls it. */
function pick(
  text: string,
  {
    agent = 'codex',
    caller = DESKTOP,
    queue,
    id = hostTestOperationId()
  }: {
    agent?: 'claude' | 'codex'
    caller?: Parameters<typeof rig.host.send>[0]
    queue?: true
    id?: string
  } = {}
) {
  const body = rigMessage(text)
  const fields = {
    body: agentSessionMessagePayload(body),
    ...(queue ? { delivery: 'queue-if-active' as const } : {}),
    targetSelection: { agent }
  }
  const envelope = {
    ...rig.envelope(fields, 'agentSession.send', id),
    expectedRuntimeFence: rig.store.getConversation(SESSION)!.currentFence
  }
  return { id, result: rig.host.send(caller, { envelope, ...fields, body, userSend: true }) }
}

const provider = () => rig.store.getRecord(SESSION)?.provider
const turnIdentity = (turnId: string) =>
  ({ provider: 'claude', sessionId: THREAD, uuid: turnId }) as const

async function write(uuid: string, body: AgentJournalItemBody, turn?: string) {
  rig.providerEvents().appendItem(turnIdentity(uuid), body, {
    turnScope: turn
      ? { kind: 'turn', turnItemId: agentJournalItemKey(turnIdentity(turn)) }
      : AGENT_JOURNAL_THREAD_SCOPE
  })
  await rig.host.flushStreamedEvents(SESSION)
}
const openTurn = (turnId: string, opener?: string) =>
  write(turnId, {
    kind: 'turn',
    turnId,
    state: 'running',
    ...(opener ? { userItemId: agentJournalSubmissionKey(opener) } : {})
  })
const reply = (turn: string) =>
  write(
    `${turn}-reply`,
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Done.' }] },
    turn
  )
const endTurn = (turnId: string, outcome: 'success' | 'failure' | 'cancellation' = 'success') =>
  write(turnId, { kind: 'turn', turnId, state: 'completed', outcome })

/** Ends the turn as failed, after the row that says why. */
async function failTurn(turnId: string, kind: 'usageLimitReached' | 'notSignedIn') {
  const words = agentSessionFailureWords(agentSessionFailureFact(kind), {
    agentName: 'Codex',
    surface: 'row'
  })
  await write(`${turnId}-failure`, { kind: 'status', tone: 'error', ...words }, turnId)
  await endTurn(turnId, 'failure')
}

/** Waits until the agent holds the message at `index`, and returns the submission it came as. */
async function handedOver(index: number): Promise<string> {
  await eventually(() => expect(rig.dispatch.mock.calls.length).toBeGreaterThan(index))
  return rig.dispatch.mock.calls[index]![0].clientMessageId
}

/** The chat's first message, answered, so a switch owes its context. */
async function seedHistory() {
  const first = await rig.workingSend()
  await openTurn('old', first)
  await reply('old')
  await rig.settleAccepted(first, 'first')
  await endTurn('old')
}

async function answer(index: number, turn: string) {
  const id = await handedOver(index)
  await openTurn(turn, id)
  await rig.settleAccepted(id, turn)
  await reply(turn)
  await endTurn(turn)
}

describe('native_chat_switch_outcome from a real send to its answer', () => {
  it('counts a queued switch once it is answered, with the fixed fields', async () => {
    const running = await rig.workingSend()
    await openTurn('old', running)
    expect(await pick('Go on', { queue: true }).result).toMatchObject({
      ok: true,
      value: { queued: { state: 'waiting' } }
    })
    await rig.settleAccepted(running, 'old')
    await reply('old')
    await endTurn('old')
    expect(results()).toEqual([])
    await answer(1, 'new')
    expect(sent.events.at(-1)).toMatchObject({
      event: 'native_chat_switch_outcome',
      properties: { agent_kind: 'codex', result: 'success', sample_rate: 0.125 }
    })
    // The same UTC day's second switch is not sampled.
    await pick('Back', { agent: 'claude' }).result
    await answer(2, 'back')
    expect(results()).toEqual(['success'])
  })

  it.each<[string, () => Promise<void>]>([
    ['turn_failed', () => endTurn('new', 'failure')],
    ['cancelled', () => endTurn('new', 'cancellation')],
    ['no_reply', () => endTurn('new')],
    ['usage_limit', () => failTurn('new', 'usageLimitReached')],
    ['no_account', () => failTurn('new', 'notSignedIn')]
  ])('reports %s from how the turn ended', async (expected, end) => {
    await seedHistory()
    await pick('Go on').result
    const id = await handedOver(1)
    await openTurn('new', id)
    await rig.settleAccepted(id, 'new')
    await end()
    expect(results()).toEqual([expected])
  })

  it.each<[string, () => unknown]>([
    ['start_failed', () => rig.failNextStart(new Error('spawn failed'))],
    [
      'no_account',
      () => rig.failNextStart(new AgentSessionAcquisitionRefusal('Not logged in', 'notSignedIn'))
    ]
  ])('reports %s from the typed rejection', async (expected, fail) => {
    await seedHistory()
    fail()
    await pick('Go on').result
    await eventually(() => expect(results()).toEqual([expected]))
  })

  it('reports switch_refused when the switch itself fails', async () => {
    await seedHistory()
    accountLookupFails = true
    await pick('Go on').result
    await eventually(() => expect(results()).toEqual(['switch_refused']))
    expect(provider()).toBe('claude')
  })

  it('reports wrong_agent when the old agent takes the message', async () => {
    await seedHistory()
    await pick('Go on').result
    const id = await handedOver(1)
    const record = rig.store.getRecord(SESSION)!
    vi.spyOn(rig.store, 'getRecord').mockReturnValue({ ...record, provider: 'claude' })
    await rig.settleAccepted(id, 'new')
    expect(results()).toEqual(['wrong_agent'])
  })
})

describe('only the switched message settles its attempt', () => {
  it('keeps missing context when a second message is steered in before the answer', async () => {
    await seedHistory()
    vi.mocked(providerHandoff.buildStructuredAgentSessionProviderHandoffText).mockResolvedValueOnce(
      null
    )
    await pick('Go on').result
    const id = await handedOver(1)
    await openTurn('new', id)
    await rig.settleAccepted(id, 'new')
    await rig.send('And this', undefined, {
      fence: rig.store.getConversation(SESSION)!.currentFence
    }).result
    await handedOver(2)
    await reply('new')
    await endTurn('new')
    expect(results()).toEqual(['context_missing'])
  })

  it("leaves a later day's pick waiting while an earlier pick to the same agent is answered", async () => {
    const running = await rig.workingSend()
    await pick('First', { queue: true }).result
    day += 1
    const second = pick('Second', { queue: true })
    await second.result
    expect(results()).toEqual(['unconfirmed'])
    await rig.settleAccepted(running, 'old')
    const first = await handedOver(1)
    await openTurn('first', first)
    await reply('first')
    await rig.deleteQueued(second.id)
    expect(results()).toEqual(['unconfirmed', 'cancelled'])
  })

  it("ignores an old turn's row and a turn another message opened", async () => {
    await seedHistory()
    await pick('Go on').result
    const id = await handedOver(1)
    await openTurn('other', 'someone-else')
    await reply('other')
    await endTurn('other')
    await openTurn('new', id)
    await rig.settleAccepted(id, 'new')
    await reply('old')
    await endTurn('new')
    expect(results()).toEqual(['no_reply'])
  })

  it("drops the attempt when the chat's history is replaced", async () => {
    const running = await rig.workingSend()
    await pick('Go on', { queue: true }).result
    const fence = rig.store.getConversation(SESSION)!.currentFence
    await rig.journal().write({ kind: 'epoch-replace', reason: 'legacy_import', fence, items: [] })
    day += 1
    expect(running).toBeDefined()
    refuseByRewind()
    await pick('Next day').result
    expect(results()).toEqual(['not_admitted'])
  })
})

/** The chat reads as holding a rewind whose outcome is unknown, which refuses every send. */
function refuseByRewind() {
  const read = rig.store.getRecord.bind(rig.store)
  vi.spyOn(rig.store, 'getRecord').mockImplementation((id) => {
    const record = read(id)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a rewind in doubt is told by its phase alone.
    return record && ({ ...record, rewind: { phase: 'prepared' } } as typeof record)
  })
}

/** The chat cannot be opened, which refuses an admitted send once `held` settles. */
const refuseByOpen = (held?: Promise<void>) =>
  vi
    .spyOn(rig.host.collaboratorsForTests().conversationDelivery, 'open')
    .mockImplementation(async () => {
      await held
      return null
    })

describe('sends the host refuses', () => {
  it('counts a chat being cleared, and answers the sender unchanged', async () => {
    await seedHistory()
    const clearing = rig.host.conversationCommand(QUEUED_RIG_CALLER, {
      envelope: {
        ...rig.envelope(
          { command: 'clear' },
          'agentSession.conversationCommand',
          hostTestOperationId()
        ),
        expectedRuntimeFence: rig.store.getConversation(SESSION)!.currentFence
      },
      command: 'clear'
    })
    const refused = await pick('Go on').result
    expect(refused).toMatchObject({ ok: false })
    await clearing
    await eventually(() => expect(results()).toEqual(['not_admitted']))
  })

  it('counts a rewind that could not be settled', async () => {
    await seedHistory()
    refuseByRewind()
    expect(await pick('Go on').result).toMatchObject({
      ok: false,
      refusal: { details: { reason: 'rewindUnconfirmed' } }
    })
    expect(results()).toEqual(['not_admitted'])
  })

  it('counts a send that threw before the journal had it', async () => {
    await seedHistory()
    vi.spyOn(rig.store, 'readCommandReceipt').mockResolvedValue({ verdict: 'absent' })
    vi.spyOn(rig.store, 'requireWritableRecord').mockImplementation(() => {
      throw new Error('disk gone')
    })
    await expect(pick('Go on').result).rejects.toThrow('disk gone')
    expect(results()).toEqual(['not_admitted'])
  })

  it('does not call a message the journal holds refused', async () => {
    await seedHistory()
    const { cursor } = rig.journal().reads
    vi.spyOn(rig.journal().reads, 'cursor').mockRejectedValue(new Error('read failed'))
    await expect(pick('Go on').result).rejects.toThrow('read failed')
    vi.spyOn(rig.journal().reads, 'cursor').mockImplementation(cursor)
    await answer(1, 'new')
    expect(results()).toEqual(['success'])
  })

  it('leaves out a replayed send, which does not use up the day either', async () => {
    await seedHistory()
    const first = pick('Go on')
    await first.result
    await answer(1, 'new')
    day += 1
    await pick('Back', { agent: 'claude' }).result
    await answer(2, 'back')
    day += 1
    expect(await pick('Go on', { id: first.id }).result).toMatchObject({ ok: true, replayed: true })
    await pick('Again').result
    await answer(3, 'again')
    expect(results()).toEqual(['success', 'success', 'success'])
  })

  it('never lets broken telemetry reach the sender', async () => {
    await seedHistory()
    settings = new Proxy(settings, {
      get: () => {
        throw new Error('settings unavailable')
      }
    })
    expect(await pick('Go on').result).toMatchObject({ ok: true })
    await answer(1, 'new')
    expect(provider()).toBe('codex')
    expect(results()).toEqual([])
  })
})

describe('who is counted, and when', () => {
  it('never sends an attempt that began with sharing off', async () => {
    const running = await rig.workingSend()
    await setOptIn('settings', false)
    await pick('Go on', { queue: true }).result
    await setOptIn('settings', true)
    await rig.settleAccepted(running, 'old')
    await answer(1, 'new')
    expect(results()).toEqual([])
    // That attempt did not use up the day.
    await pick('Back', { agent: 'claude' }).result
    await answer(2, 'back')
    expect(results()).toEqual(['success'])
  })

  it('never sends a pick made with sharing off and refused after it is turned on', async () => {
    await seedHistory()
    const held = Promise.withResolvers<void>()
    const read = rig.store.readCommandReceipt.bind(rig.store)
    const reading = vi
      .spyOn(rig.store, 'readCommandReceipt')
      .mockImplementation(async (...args) => {
        await held.promise
        return read(...args)
      })
    refuseByOpen()
    await setOptIn('settings', false)
    const { result } = pick('Go on')
    await eventually(() => expect(reading).toHaveBeenCalled())
    await setOptIn('settings', true)
    held.resolve()
    expect(await result).toMatchObject({ ok: false, refusal: AGENT_SESSION_NOT_ATTACHED })
    expect(results()).toEqual([])
  })

  it("keeps the next day's sample when a skipped pick is refused after midnight", async () => {
    await seedHistory()
    const opening = refuseByOpen()
    expect(await pick('Go on').result).toMatchObject({ ok: false })
    expect(results()).toEqual(['not_admitted'])
    const held = Promise.withResolvers<void>()
    opening.mockRestore()
    const holding = refuseByOpen(held.promise)
    const skipped = pick('Again')
    await eventually(() => expect(holding).toHaveBeenCalled())
    day += 1
    held.resolve()
    expect(await skipped.result).toMatchObject({ ok: false, refusal: AGENT_SESSION_NOT_ATTACHED })
    holding.mockRestore()
    await pick('Next day').result
    await answer(1, 'new')
    expect(results()).toEqual(['not_admitted', 'success'])
  })

  it.each([
    ['nothing when sharing is off at the end', false, []],
    ['the attempt when sharing is back on by the end', true, ['success']]
  ])('sends %s', async (_name, backOn, expected) => {
    await seedHistory()
    await pick('Go on').result
    await setOptIn('settings', false)
    if (backOn) {
      await setOptIn('settings', true)
    }
    await answer(1, 'new')
    expect(results()).toEqual(expected)
  })

  it("counts the next day's first switch after one that ended past midnight", async () => {
    await seedHistory()
    await pick('Go on').result
    day += 1
    await answer(1, 'new')
    expect(settings.telemetry?.chatMessageSentDays?.switch).toBe(day)
    await pick('Back', { agent: 'claude' }).result
    await answer(2, 'back')
    expect(results()).toEqual(['success', 'success'])
  })

  it('remembers across a restart that the day was taken', async () => {
    vi.resetModules()
    const client = await import('../../../../telemetry/client')
    const restarted = await import('../../../../telemetry/native-chat-switch-outcome')
    startTelemetry(undefined, { switch: day }, client.initTelemetry)
    const answer = { ok: false as const, refusal: AGENT_SESSION_NOT_ATTACHED }
    const send = () =>
      restarted.watchChatSwitchSend(
        () => rig.store.getRecord(SESSION),
        DESKTOP,
        {
          envelope: { clientOperationId: hostTestOperationId() },
          body: {},
          userSend: true,
          targetSelection: { agent: 'codex' }
        },
        async () => answer
      )
    expect(await send()).toBe(answer)
    expect(results()).toEqual([])
    day += 1
    await send()
    await client.shutdownTelemetry()
    expect(results()).toEqual(['not_admitted'])
  })

  it('leaves out other senders, the same agent and installs outside the fixed eighth', async () => {
    refuseByRewind()
    const refused = async (options?: Parameters<typeof pick>[1]) => {
      expect(await pick('Go on', options).result).toMatchObject({ ok: false })
      return results()
    }
    expect(await refused({ agent: 'claude' })).toEqual([])
    expect(await refused({ caller: { ...QUEUED_RIG_CALLER, userClient: 'mobile' } })).toEqual([])
    expect(await refused({ caller: { ...DESKTOP, telemetryOwnerKey: 'paired-1' } })).toEqual([])
    startTelemetry('2fffffff-1111-4111-8111-111111111111')
    expect(await refused()).toEqual([])
    startTelemetry()
    expect(await refused()).toEqual(['not_admitted'])
  })
})
