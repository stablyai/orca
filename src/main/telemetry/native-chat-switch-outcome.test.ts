import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalWriterCommit } from '../native-chat/agent-session-journal/journal-writer-changes'
import type { AgentSessionJournal } from '../native-chat/agent-session-journal/journal-store'
import type { StructuredAgentSessionCaller } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { Store } from '../persistence/loading-store/store'

type CapturedMessage = {
  distinctId: string
  event: string
  properties: Record<string, unknown>
}

const fakeInstances: FakePostHog[] = []

class FakePostHog {
  optedOut = false
  captured: CapturedMessage[] = []

  constructor() {
    fakeInstances.push(this)
  }

  optOut(): Promise<void> {
    this.optedOut = true
    return Promise.resolve()
  }

  optIn(): Promise<void> {
    this.optedOut = false
    return Promise.resolve()
  }

  capture(message: CapturedMessage): void {
    this.captured.push(message)
  }

  on(): () => void {
    return () => {}
  }

  flush(): Promise<void> {
    return Promise.resolve()
  }

  shutdown(): Promise<void> {
    return Promise.resolve()
  }
}

vi.mock('posthog-node', () => ({
  PostHog: FakePostHog
}))

vi.mock('../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.5.0', isPackaged: () => false }),
  hasAppEnvironment: () => true
}))

vi.mock('../network/http-client', () => ({
  getMainHttpClient: () => ({ fetch: vi.fn() })
}))

vi.mock('electron', () => ({ app: { isPackaged: false } }))

const DAY_MS = 86_400_000
const DAY_1_NOW = 20_500 * DAY_MS + 1_000
const DAY_2_NOW = 20_501 * DAY_MS + 1_000

const CLEAR_ENV_VARS = [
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
] as const

const LOCAL_DESKTOP: StructuredAgentSessionCaller = {
  userClient: 'desktop',
  callerKey: 'desktop-1'
}

function makeRecord(sessionId: string, provider = 'claude'): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only sessionId and provider are read by beginChatSwitch and beforeSend.
  return { sessionId, provider } as unknown as AgentSessionRecord
}

function makeStore(options: {
  installId?: string
  optedIn?: boolean
  switchDay?: number
  throwOnGetSettings?: boolean
}) {
  let settings: GlobalSettings = {
    ...getDefaultSettings('/home'),
    telemetry: {
      optedIn: options.optedIn ?? true,
      installId: options.installId ?? '01111111-1111-4111-8111-111111111111',
      existedBeforeTelemetryRelease: false,
      ...(options.switchDay !== undefined
        ? { chatMessageSentDays: { switch: options.switchDay } }
        : {})
    }
  }
  const updateSettings = vi.fn((patch: Partial<GlobalSettings>) => {
    settings = { ...settings, ...patch }
  })
  const stub = {
    getActivityBarPosition: () => 'side',
    getSettings: () => {
      if (options.throwOnGetSettings) {
        throw new Error('settings unavailable')
      }
      return settings
    },
    updateSettings,
    getRepos: () => []
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements only Store methods used by telemetry.
    store: stub as unknown as Store,
    getSettings: () => settings,
    updateSettings
  }
}

function makeJournal(
  submission: (id: string) => Promise<{ rejection?: unknown } | null> = async () => null
): AgentSessionJournal {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observeChatSwitch only calls journal.reads.submission.
  return { reads: { submission: vi.fn(submission) } } as unknown as AgentSessionJournal
}

function queuedCard(messageId: string, state: 'waiting' | 'returned' | 'withdrawn') {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observeChatSwitch reads only messageId and state on cards.
  return { messageId, state } as unknown as NonNullable<
    JournalWriterCommit['publication']
  >['cards'][number]
}

function makeCommit(
  publication: Partial<NonNullable<JournalWriterCommit['publication']>>
): JournalWriterCommit {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observeChatSwitch only reads commit.publication fields.
  return {
    publication: {
      items: [],
      cards: [],
      receipts: [],
      ...publication
    }
  } as unknown as JournalWriterCommit
}

function turnItem(
  itemId: string,
  state: 'running' | 'completed' | 'interrupted' | 'unverifiable',
  outcome?: 'success' | 'failure' | 'cancellation' | 'superseded'
) {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: DAY_1_NOW,
    body: {
      kind: 'turn' as const,
      turnId: itemId,
      state,
      ...(outcome ? { outcome } : {})
    }
  }
}

function assistantItem(itemId = 'msg-assistant-1') {
  return {
    itemId,
    revision: 1,
    sequence: 2,
    observedAt: DAY_1_NOW,
    body: {
      kind: 'message' as const,
      role: 'assistant' as const,
      blocks: [{ type: 'text' as const, text: 'Done.' }]
    }
  }
}

async function initRealTelemetry(options: Parameters<typeof makeStore>[0] = {}) {
  const storeHandle = makeStore(options)
  const client = await import('./client')
  let runStart: (() => void) | undefined
  client.initTelemetry(storeHandle.store, (cb) => {
    runStart = cb
    return () => {}
  })
  runStart?.()
  await vi.waitFor(() => {
    expect(fakeInstances).toHaveLength(1)
  })
  const mod = await import('./native-chat-switch-outcome')
  const captured = () =>
    fakeInstances[0]!.captured
      .filter((m) => m.event === 'native_chat_switch_outcome')
      .map((m) => ({
        agent_kind: m.properties.agent_kind,
        result: m.properties.result,
        sample_rate: m.properties.sample_rate
      }))
  return { client, mod, storeHandle, captured }
}

describe('native_chat_switch_outcome', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(DAY_1_NOW)
    vi.resetModules()
    fakeInstances.length = 0
    vi.stubGlobal('ORCA_BUILD_IDENTITY', 'stable')
    vi.stubGlobal('ORCA_POSTHOG_WRITE_KEY', 'phc_test_key')
    for (const envVar of CLEAR_ENV_VARS) {
      vi.stubEnv(envVar, '')
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('records success once per UTC day and respects the saved switch day across restarts', async () => {
    const { client, mod, storeHandle, captured } = await initRealTelemetry()
    const journal = makeJournal()
    const record = makeRecord('s1', 'claude')

    mod.beginChatSwitch(record, LOCAL_DESKTOP, 'm1', 'codex')
    expect(mod.noteChatSwitchContext('s1', true, 'prior context')).toBe('prior context')
    mod.observeChatSwitch(
      's1',
      journal,
      makeCommit({
        insertedItemIds: ['turn-1'],
        items: [turnItem('turn-1', 'running'), assistantItem()]
      }),
      () => 'codex'
    )
    mod.observeChatSwitch(
      's1',
      journal,
      makeCommit({ items: [turnItem('turn-1', 'completed', 'success')] }),
      () => 'codex'
    )

    expect(captured()).toEqual([{ agent_kind: 'codex', result: 'success', sample_rate: 0.125 }])
    expect(storeHandle.getSettings().telemetry?.chatMessageSentDays?.switch).toBe(20_500)

    // Second switch on the same UTC day is ignored.
    mod.beginChatSwitch(makeRecord('s2', 'codex'), LOCAL_DESKTOP, 'm2', 'claude')
    mod.noteChatSwitchNotAdmitted('m2')
    expect(captured()).toHaveLength(1)
    await client.shutdownTelemetry()

    // Restart on the same UTC day with saved switch day skips claiming again.
    vi.resetModules()
    fakeInstances.length = 0
    const restarted = await initRealTelemetry({ switchDay: 20_500 })
    restarted.mod.beginChatSwitch(makeRecord('s3', 'claude'), LOCAL_DESKTOP, 'm3', 'antigravity')
    restarted.mod.noteChatSwitchNotAdmitted('m3')
    expect(restarted.captured()).toEqual([])

    // Next UTC day claims again.
    vi.setSystemTime(DAY_2_NOW)
    restarted.mod.beginChatSwitch(makeRecord('s3', 'claude'), LOCAL_DESKTOP, 'm4', 'antigravity')
    restarted.mod.noteChatSwitchNotAdmitted('m4')
    expect(restarted.captured()).toEqual([
      { agent_kind: 'antigravity', result: 'not_admitted', sample_rate: 0.125 }
    ])
    await restarted.client.shutdownTelemetry()
  })

  it('reports every non-success result accurately', async () => {
    const rejectionCases: {
      rejection: unknown
      expected: string
    }[] = [
      {
        rejection: agentSessionFailureFact('agentSwitchFailed', {
          agentSwitch: { toAgent: 'codex', cause: 'noAccount' }
        }),
        expected: 'no_account'
      },
      { rejection: agentSessionFailureFact('notSignedIn'), expected: 'no_account' },
      {
        rejection: agentSessionFailureFact('agentSwitchFailed', {
          agentSwitch: { toAgent: 'codex', cause: 'unavailable' }
        }),
        expected: 'switch_refused'
      },
      { rejection: agentSessionFailureFact('startFailed'), expected: 'start_failed' },
      { rejection: agentSessionFailureFact('cancelled'), expected: 'cancelled' },
      { rejection: agentSessionFailureFact('chatClosed'), expected: 'cancelled' },
      { rejection: agentSessionFailureFact('usageLimitReached'), expected: 'usage_limit' }
    ]

    for (const [index, entry] of rejectionCases.entries()) {
      vi.resetModules()
      fakeInstances.length = 0
      vi.setSystemTime(DAY_1_NOW + index * DAY_MS)
      const { client, mod, captured } = await initRealTelemetry()
      const journal = makeJournal(async () => ({ rejection: entry.rejection }))
      mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
      mod.observeChatSwitch(
        's1',
        journal,
        makeCommit({
          promptDispatches: [{ clientMessageId: 'm1', state: 'rejected' }],
          cards: [queuedCard('m1', 'returned')]
        }),
        () => 'claude'
      )
      await vi.waitFor(() => {
        expect(captured()).toEqual([
          { agent_kind: 'codex', result: entry.expected, sample_rate: 0.125 }
        ])
      })
      await client.shutdownTelemetry()
    }

    // wrong_agent, context_missing, turn_failed, no_reply, cancelled (withdrawn + turn),
    // usage_limit (same-commit status + turn end, matching Pi), unconfirmed (later day + unverifiable).
    const commitScenarios: {
      name: string
      run: (
        mod: Awaited<ReturnType<typeof initRealTelemetry>>['mod'],
        journal: AgentSessionJournal
      ) => void
      expected: { agent_kind: string; result: string; sample_rate: number }[]
    }[] = [
      {
        name: 'wrong_agent',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
          mod.observeChatSwitch(
            's1',
            journal,
            makeCommit({ promptDispatches: [{ clientMessageId: 'm1', state: 'accepted' }] }),
            () => 'claude'
          )
        },
        expected: [{ agent_kind: 'codex', result: 'wrong_agent', sample_rate: 0.125 }]
      },
      {
        name: 'context_missing',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
          expect(mod.noteChatSwitchContext('s1', true, null)).toBeNull()
          mod.observeChatSwitch(
            's1',
            journal,
            makeCommit({
              insertedItemIds: ['t1'],
              items: [turnItem('t1', 'completed', 'success'), assistantItem()]
            }),
            () => 'codex'
          )
        },
        expected: [{ agent_kind: 'codex', result: 'context_missing', sample_rate: 0.125 }]
      },
      {
        name: 'turn_failed',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
          mod.observeChatSwitch(
            's1',
            journal,
            makeCommit({
              insertedItemIds: ['t1'],
              items: [turnItem('t1', 'completed', 'failure')]
            }),
            () => 'codex'
          )
        },
        expected: [{ agent_kind: 'codex', result: 'turn_failed', sample_rate: 0.125 }]
      },
      {
        name: 'no_reply',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
          mod.observeChatSwitch(
            's1',
            journal,
            makeCommit({
              insertedItemIds: ['t1'],
              items: [turnItem('t1', 'completed', 'success')]
            }),
            () => 'codex'
          )
        },
        expected: [{ agent_kind: 'codex', result: 'no_reply', sample_rate: 0.125 }]
      },
      {
        name: 'cancelled via withdrawn card',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
          mod.observeChatSwitch(
            's1',
            journal,
            makeCommit({ cards: [queuedCard('m1', 'withdrawn')] }),
            () => 'claude'
          )
        },
        expected: [{ agent_kind: 'codex', result: 'cancelled', sample_rate: 0.125 }]
      },
      {
        name: 'cancelled via turn cancellation',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
          mod.observeChatSwitch(
            's1',
            journal,
            makeCommit({
              insertedItemIds: ['t1'],
              items: [turnItem('t1', 'interrupted', 'cancellation')]
            }),
            () => 'codex'
          )
        },
        expected: [{ agent_kind: 'codex', result: 'cancelled', sample_rate: 0.125 }]
      },
      {
        name: 'usage_limit in same commit as turn failure',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'pi')
          mod.observeChatSwitch(
            's1',
            journal,
            makeCommit({
              insertedItemIds: ['t1'],
              items: [
                turnItem('t1', 'running'),
                {
                  itemId: 'err-1',
                  revision: 1,
                  sequence: 2,
                  observedAt: DAY_1_NOW,
                  body: {
                    kind: 'status',
                    tone: 'warning',
                    ...agentSessionFailureWords(agentSessionFailureFact('usageLimitReached'), {
                      agentName: 'Pi',
                      surface: 'row'
                    })
                  }
                },
                turnItem('t1', 'completed', 'failure')
              ]
            }),
            () => 'pi'
          )
        },
        expected: [{ agent_kind: 'pi', result: 'usage_limit', sample_rate: 0.125 }]
      },
      {
        name: 'unconfirmed via unverifiable turn',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
          mod.observeChatSwitch(
            's1',
            journal,
            makeCommit({
              insertedItemIds: ['t1'],
              items: [turnItem('t1', 'unverifiable')]
            }),
            () => 'codex'
          )
        },
        expected: [{ agent_kind: 'codex', result: 'unconfirmed', sample_rate: 0.125 }]
      },
      {
        name: 'unconfirmed when prior day attempt is superseded on a later day',
        run: (mod, journal) => {
          mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
          vi.setSystemTime(DAY_2_NOW)
          mod.beginChatSwitch(makeRecord('s2', 'codex'), LOCAL_DESKTOP, 'm2', 'claude')
          mod.observeChatSwitch(
            's2',
            journal,
            makeCommit({
              insertedItemIds: ['t2'],
              items: [turnItem('t2', 'completed', 'success'), assistantItem()]
            }),
            () => 'claude'
          )
        },
        expected: [
          { agent_kind: 'codex', result: 'unconfirmed', sample_rate: 0.125 },
          { agent_kind: 'claude-code', result: 'success', sample_rate: 0.125 }
        ]
      }
    ]

    for (const scenario of commitScenarios) {
      vi.resetModules()
      fakeInstances.length = 0
      vi.setSystemTime(DAY_1_NOW)
      const { client, mod, captured } = await initRealTelemetry()
      scenario.run(mod, makeJournal())
      expect(captured(), scenario.name).toEqual(scenario.expected)
      await client.shutdownTelemetry()
    }
  })

  it('tracks a queued switch and ignores a requeued waiting rejection until it finishes', async () => {
    const { client, mod, captured } = await initRealTelemetry()
    const submission = vi.fn(async () => ({ rejection: agentSessionFailureFact('startFailed') }))
    const journal = makeJournal(submission)
    let activeProvider = 'claude'

    mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'card-1', 'codex')

    // Old agent finishes its prior turn while card-1 is still waiting; ignored.
    mod.observeChatSwitch(
      's1',
      journal,
      makeCommit({
        insertedItemIds: ['old-turn'],
        items: [turnItem('old-turn', 'completed', 'success'), assistantItem('old-reply')],
        cards: [queuedCard('card-1', 'waiting')]
      }),
      () => activeProvider
    )

    // Requeued rejection puts card-1 back to waiting; do not finish or read submission.
    mod.observeChatSwitch(
      's1',
      journal,
      makeCommit({
        promptDispatches: [
          { clientMessageId: 'sub-1', queuedMessageId: 'card-1', state: 'rejected' }
        ],
        cards: [queuedCard('card-1', 'waiting')]
      }),
      () => activeProvider
    )
    expect(submission).not.toHaveBeenCalled()
    expect(captured()).toEqual([])

    // Switch commits, queued card dispatches under a fresh clientMessageId, and target answers.
    activeProvider = 'codex'
    mod.observeChatSwitch(
      's1',
      journal,
      makeCommit({
        promptDispatches: [
          { clientMessageId: 'sub-2', queuedMessageId: 'card-1', state: 'accepted' }
        ],
        insertedItemIds: ['new-turn'],
        items: [turnItem('new-turn', 'running')]
      }),
      () => activeProvider
    )
    mod.observeChatSwitch(
      's1',
      journal,
      makeCommit({
        items: [assistantItem('codex-reply'), turnItem('new-turn', 'completed', 'success')]
      }),
      () => activeProvider
    )

    expect(captured()).toEqual([{ agent_kind: 'codex', result: 'success', sample_rate: 0.125 }])
    await client.shutdownTelemetry()
  })

  it('excludes same-agent sends, phone sends, paired hosts, unsampled installs, and opted-out profiles', async () => {
    const exclusions: {
      name: string
      storeOptions?: Parameters<typeof makeStore>[0]
      caller: StructuredAgentSessionCaller
      current: string
      target: string
    }[] = [
      { name: 'same agent', caller: LOCAL_DESKTOP, current: 'claude', target: 'claude' },
      {
        name: 'phone',
        caller: { clientKind: 'mobile', userClient: 'mobile', callerKey: 'phone-1' },
        current: 'claude',
        target: 'codex'
      },
      {
        name: 'paired host',
        caller: {
          clientKind: 'runtime',
          userClient: 'desktop',
          telemetryOwnerKey: 'paired-desktop-1',
          callerKey: 'paired-1'
        },
        current: 'claude',
        target: 'codex'
      },
      {
        name: 'install outside sample',
        storeOptions: { installId: '2fffffff-1111-4111-8111-111111111111' },
        caller: LOCAL_DESKTOP,
        current: 'claude',
        target: 'codex'
      },
      {
        name: 'opted out',
        storeOptions: { optedIn: false },
        caller: LOCAL_DESKTOP,
        current: 'claude',
        target: 'codex'
      }
    ]

    for (const entry of exclusions) {
      vi.resetModules()
      fakeInstances.length = 0
      const { client, mod, storeHandle, captured } = await initRealTelemetry(entry.storeOptions)
      mod.beginChatSwitch(makeRecord('s1', entry.current), entry.caller, 'm1', entry.target)
      mod.noteChatSwitchNotAdmitted('m1')
      expect(captured(), entry.name).toEqual([])
      expect(
        storeHandle.getSettings().telemetry?.chatMessageSentDays?.switch,
        entry.name
      ).toBeUndefined()
      await client.shutdownTelemetry()
    }
  })

  it('does one lookup and zero reads when a commit arrives for a chat with no pending attempt', async () => {
    const { client, mod } = await initRealTelemetry()
    const provider = vi.fn(() => 'codex')
    const reads = new Proxy(
      {},
      {
        get() {
          throw new Error('journal.reads must not be touched without a pending attempt')
        }
      }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: proxy guards against any read access.
    const journal = { reads } as unknown as AgentSessionJournal
    const commit = makeCommit({
      promptDispatches: [{ clientMessageId: 'm1', state: 'rejected' }],
      insertedItemIds: ['t1'],
      items: [turnItem('t1', 'completed', 'success'), assistantItem()]
    })

    // No pending attempt at all.
    mod.observeChatSwitch('s1', journal, commit, provider)
    expect(provider).not.toHaveBeenCalled()

    // Pending attempt exists for a different chat.
    mod.beginChatSwitch(makeRecord('other-chat', 'claude'), LOCAL_DESKTOP, 'm-other', 'codex')
    mod.observeChatSwitch('s1', journal, commit, provider)
    expect(provider).not.toHaveBeenCalled()

    await client.shutdownTelemetry()
  })

  it('leaves sends, switches, and publication delivery unaffected when telemetry or observer throws', async () => {
    const { beforeSend } =
      await import('../native-chat/agent-session-wire/operations/structured-agent-session-send-preparation')
    const { createStructuredAgentSessionPublicationWiring } =
      await import('../native-chat/agent-session-wire/host/structured-agent-session-publication-wiring')

    // 0. Slash command sends do not claim the day's switch attempt.
    const { client: cmdClient, captured: cmdCaptured } = await initRealTelemetry()
    const cmdBlocked = await beforeSend(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: beforeSend does not touch context for non-continuation sends.
      {} as never,
      makeRecord('s-cmd', 'claude'),
      {
        envelope: {
          sessionId: 's-cmd',
          clientOperationId: 'm-cmd',
          expectedRuntimeFence: null,
          payloadFingerprint: 'fp-cmd'
        },
        body: { command: { name: 'compact' } },
        userSend: true,
        targetSelection: { agent: 'codex' }
      },
      LOCAL_DESKTOP
    )
    expect(cmdBlocked).toBeNull()
    const { noteChatSwitchNotAdmitted } = await import('./native-chat-switch-outcome')
    noteChatSwitchNotAdmitted('m-cmd')
    expect(cmdCaptured()).toEqual([])
    await cmdClient.shutdownTelemetry()

    // 1. Throwing telemetrySettings during beforeSend does not break the send.
    const throwingStore = makeStore({ throwOnGetSettings: true })
    const client = await import('./client')
    client._setStoreForTests(throwingStore.store)
    const blocked = await beforeSend(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: beforeSend does not touch context for non-continuation sends.
      {} as never,
      makeRecord('s1', 'claude'),
      {
        envelope: {
          sessionId: 's1',
          clientOperationId: 'm1',
          expectedRuntimeFence: null,
          payloadFingerprint: 'fp-1'
        },
        userSend: true,
        targetSelection: { agent: 'codex' }
      },
      LOCAL_DESKTOP
    )
    expect(blocked).toBeNull()

    // 2. Throwing track during finish (not_admitted + observer) does not break forgetUnadmittedSend or observeChatSwitch.
    vi.resetModules()
    vi.doMock('./client', () => ({
      telemetrySettings: () => ({
        optedIn: true,
        installId: '01111111-1111-4111-8111-111111111111',
        existedBeforeTelemetryRelease: false
      }),
      track: () => {
        throw new Error('telemetry track boom')
      }
    }))
    const mod = await import('./native-chat-switch-outcome')
    const prep =
      await import('../native-chat/agent-session-wire/operations/structured-agent-session-send-preparation')

    mod.beginChatSwitch(makeRecord('s1', 'claude'), LOCAL_DESKTOP, 'm1', 'codex')
    const session = { restartSelection: { messageId: 'm1', current: null } }
    expect(() =>
      prep.forgetUnadmittedSend(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal sessions map to verify settleRestartSelection still runs.
        { sessions: new Map([['s1', session]]) } as never,
        { sessionId: 's1', journal: makeJournal() },
        'm1'
      )
    ).not.toThrow()
    expect(session.restartSelection).toBeUndefined()

    // Throwing provider() and rejecting submission read in observeChatSwitch never throw or reject unhandled.
    vi.setSystemTime(DAY_2_NOW)
    mod.beginChatSwitch(makeRecord('s2', 'claude'), LOCAL_DESKTOP, 'm2', 'codex')
    expect(() =>
      mod.observeChatSwitch(
        's2',
        makeJournal(),
        makeCommit({ insertedItemIds: ['t1'], items: [turnItem('t1', 'running')] }),
        () => {
          throw new Error('provider lookup boom')
        }
      )
    ).not.toThrow()
    expect(() =>
      mod.observeChatSwitch(
        's2',
        makeJournal(async () => {
          throw new Error('submission read failed')
        }),
        makeCommit({ promptDispatches: [{ clientMessageId: 'm2', state: 'rejected' }] }),
        () => 'codex'
      )
    ).not.toThrow()
    await Promise.resolve()

    // 3. Throwing observer inside publication wiring leaves delivery and off-account retry unaffected.
    const retryOffAccount = vi.fn()
    const deliverFrames = vi.fn()
    const afterCommit = vi.fn()
    let commitListener: ((commit: JournalWriterCommit) => void) | undefined
    const journal = {
      cursor: () => ({ epoch: 'e1', sequence: 1 }),
      observeCommits: (fn: (commit: JournalWriterCommit) => void) => {
        commitListener = fn
        return () => {}
      },
      epochReplacements: { observe: () => () => {} },
      stopMarks: { observeSettleEdges: () => () => {} }
    }
    const conversations = createStructuredAgentSessionPublicationWiring({
      client: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal client delivery stub for publication wiring test.
        ({
          requestFailures: { observe: vi.fn(), forget: vi.fn() },
          turnCompletionFeed: { replyEnds: { noteCommit: vi.fn() } },
          subscribers: { deliverFrames },
          publishJournal: vi.fn()
        }) as never,
      delivery: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal conversation delivery stub for publication wiring test.
        ({
          hasPendingOffAccount: () => true,
          retryOffAccount,
          noteOffAccountCommit: vi.fn(),
          closed: vi.fn(),
          afterCommit,
          afterSettleEdge: vi.fn()
        }) as never,
      opened: vi.fn(),
      deps: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: store.getRecord throws to simulate a broken observer read.
        ({
          agents: {},
          store: {
            getRecord: () => {
              throw new Error('store boom')
            }
          },
          logger: { warn: vi.fn() }
        }) as never,
      now: () => DAY_2_NOW,
      observeRows: () => undefined
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal host session entry for conversations.set.
    conversations.set('s2', { journal } as never)
    commitListener?.({
      ...makeCommit({ items: [turnItem('t1', 'completed', 'success')] }),
      cursor: { epoch: 'e1', sequence: 2 },
      inputChanged: true,
      keys: [],
      items: [],
      inputKeys: [],
      effects: []
    })
    await Promise.resolve()

    expect(retryOffAccount).toHaveBeenCalledWith('s2')
    expect(deliverFrames).toHaveBeenCalled()
    expect(afterCommit).toHaveBeenCalledWith('s2', journal)
  })
})
