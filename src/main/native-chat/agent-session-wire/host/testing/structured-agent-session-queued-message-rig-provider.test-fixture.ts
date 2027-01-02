import {
  withInputOffer,
  admitStructuredAgentSessionInput
} from '../../delivery/structured-agent-session-input-admission'
import type { TestAgentSessionRecordStoreOptions } from '../../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import type { AgentSessionAccountHome } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import type { StructuredAgentSessionTargetSelection } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { vi, type Mock } from 'vitest'
import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import {
  claudeProviderHandle,
  codexProviderHandle
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionRecordStore } from '../../../../runtime/agent-session/records/agent-session-record-store'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from '../../providers/structured-agent-session-adapter'
import type { StructuredAgentSessionEventSink } from '../../journal-ingress/structured-agent-session-event-sink'
import type { AgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionHost } from '../structured-agent-session-host'
import { startsWhenPublished } from './structured-agent-session-instant-start.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'

// With how the rig opens its record store, such as the bots teammates' Homes are titled by.
export type QueuedRigProviderOptions = TestAgentSessionRecordStoreOptions & {
  acquiredAccountHome?: () => AgentSessionAccountHome
  acquiredProcess?: { pid: number; processStartTimeMs: number | null }
  /** The saved account each child launches on, and what a start would record now. */
  accountKey?: () => string
  /** What a running child should match, when not `accountKey` (null: hold it where it is). */
  launchAccountKey?: () => string | null
  agent?: 'claude'
  rewind?: NonNullable<StructuredAgentSessionAdapter['rewind']>
  recoverRewind?: NonNullable<StructuredAgentSessionAdapter['recoverRewind']>
  /** Resume the saved thread on later children after close/death. */
  restartable?: true
  /** Whether a start now would run a newer Claude than the live child; yes by default. */
  newerCliInstalled?: () => Promise<boolean>
  noteCliUpdated?: () => void
  /** Startup never answers; queued input cannot run. */
  starting?: true
  /** Wait for stopped work to end or grace expiry before closing the child. */
  windsDown?: true
  /** The model its child reports running; otherwise the agent's own `default`. */
  reportsModel?: string
  reportsEffort?: string
  reportsInteractionMode?: 'default' | 'plan'
  readOptions?: NonNullable<StructuredAgentSessionAdapter['readOptions']>
  /** The first acquisition hands back a kept agent that had already ended (`KEPT_ENDED`);
   *  `during-startup`: its open fails as its connection closes. */
  endedBeforeAcquire?: true | 'during-startup'
  /** Set false to simulate a provider adapter that lacks turn-only interruptTurn. */
  supportsTurnInterrupt?: boolean
  /** Link the conversation as the child opens, as ACP agents do, not as it is acquired. */
  linksOnOpen?: true
  /** Puts real provider code ahead of the scripted provider (its opener before each acquire). */
  wrapAdapter?: (scripted: StructuredAgentSessionAdapter) => StructuredAgentSessionAdapter
}

export const KEPT_ENDED_GENERATION = 'kept-ended'

/** How long a winding-down child is given after the interrupt before the Stop ends it. */
export const QUEUED_RIG_STOP_GRACE_MS = 2_000

export function createQueuedRigProvider(
  getStore: () => Pick<AgentSessionRecordStore, 'getRecord'>,
  options: QueuedRigProviderOptions,
  host: () => StructuredAgentSessionHost
) {
  // Admitted sends owe work until explicitly settled.
  const admitted = async () => ({ state: 'admitted' as const })
  const dispatch: Mock<
    (
      input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]
    ) => Promise<AgentSessionDispatchOutcome>
  > = vi.fn(admitted)
  const starts: Mock<() => void> = vi.fn()
  let startHold: Promise<void> | null = null
  let startFailure: Error | null = null
  // Acceptance precedes the later finishCompact turn-end event.
  const compact: Mock<NonNullable<StructuredAgentSessionAdapter['compact']>> = vi.fn(async () => ({
    state: 'accepted' as const,
    providerIdentity: null
  }))
  const cancelTurn: Mock<StructuredAgentSessionAdapter['cancelTurn']> = vi.fn(async () => ({
    cancelled: true
  }))
  const interruptTurn: Mock<NonNullable<StructuredAgentSessionAdapter['interruptTurn']>> = vi.fn(
    async ({ turnId }) => ({
      cancelled: true,
      turnId
    })
  )
  const setOption: Mock<StructuredAgentSessionAdapter['setOption']> = vi.fn(async () => undefined)
  const closeSession: Mock<NonNullable<StructuredAgentSessionAdapter['closeSession']>> = vi.fn(
    async () => true
  )
  const releaseAcquisition: Mock<NonNullable<StructuredAgentSessionAdapter['releaseAcquisition']>> =
    vi.fn(async () => true)
  let events: StructuredAgentSessionEventSink | undefined
  let proveOpen: (() => void) | null = null
  const openLinks = new Map<string, AgentSessionProviderHandleLink>()

  const reported = () => ({
    model: options.reportsModel ?? 'default',
    ...(options.reportsEffort ? { effort: options.reportsEffort } : {}),
    ...(options.reportsInteractionMode ? { interactionMode: options.reportsInteractionMode } : {})
  })
  const scripted: StructuredAgentSessionAdapter = {
    ...(options.agent === 'claude'
      ? {
          newerCliInstalled: options.newerCliInstalled ?? (async () => true),
          noteCliUpdated: options.noteCliUpdated
        }
      : {}),
    ...(options.readOptions ? { readOptions: options.readOptions } : {}),
    open: (input) => {
      const link = options.linksOnOpen ? openLinks.get(input.sessionId) : undefined
      const opened = () => ({ reportedOptions: reported(), ...(link ? { link } : {}) })
      return options.endedBeforeAcquire === 'during-startup' &&
        input.acquisitionGeneration === KEPT_ENDED_GENERATION
        ? Promise.reject(new Error('kept agent connection closed'))
        : options.starting
          ? new Promise((resolve) => {
              proveOpen = () => resolve(opened())
            })
          : Promise.resolve(opened())
    },
    acquire: async ({ identity, fence, spawnToken, events: sink }) => {
      starts()
      const hold = startHold
      startHold = null
      await hold
      const failure = startFailure
      startFailure = null
      if (failure) {
        throw failure
      }
      events = sink
      const record = getStore().getRecord(identity.sessionId)
      const context = record ? activeProviderContext(record) : null
      const resumes = options.restartable === true && context?.head != null
      const thread = context?.pendingClear
        ? `${THREAD}-context-${record!.providerContextBoundary!.operationId}`
        : (context?.head?.handle.nativeId ?? THREAD)
      const accountHome = options.acquiredAccountHome?.()
      const accountKey = options.accountKey?.()
      const link: AgentSessionProviderHandleLink = {
        linkId: `link-${fence}`,
        handle:
          identity.agent === 'claude'
            ? claudeProviderHandle(thread, null)
            : identity.agent === 'codex'
              ? codexProviderHandle(thread)
              : { transport: 'acp', agent: identity.agent, nativeId: thread },
        origin: resumes ? 'resumed' : 'created',
        mintedAtFence: fence,
        observedAt: NOW
      }
      openLinks.set(identity.sessionId, link)
      return {
        process: {
          hostId: 'local',
          pid: options.acquiredProcess?.pid ?? 4242,
          processStartTimeMs:
            options.acquiredProcess !== undefined
              ? options.acquiredProcess.processStartTimeMs
              : 1_700_000_000_000,
          spawnToken
        },
        acquisitionGeneration:
          options.endedBeforeAcquire && starts.mock.calls.length === 1
            ? KEPT_ENDED_GENERATION
            : 'generation-1',
        launchAccount:
          accountHome || accountKey !== undefined
            ? {
                kind: 'fresh' as const,
                route: accountKey ? ('managed' as const) : ('unknown' as const),
                ...(accountHome ? { accountHome } : {}),
                ...(accountKey ? { accountId: accountKey } : {})
              }
            : { kind: 'untracked' as const },
        ...(accountKey === undefined ? {} : { accountKey }),
        ...(options.linksOnOpen ? {} : { link })
      }
    },
    dispatch: standInDispatch(dispatch, () => dispatch.getMockImplementation() !== admitted),
    ...(options.accountKey
      ? { launchAccountKey: options.launchAccountKey ?? options.accountKey }
      : {}),
    captureMessageSteeringInputs: () => ({
      kind: 'codex',
      compiler: {
        active: reported(),
        activeInput: reported(),
        defaults: reported(),
        models: [],
        listedServiceTiers: []
      }
    }),
    closeSession,
    releaseAcquisition,
    compact,
    cancelTurn,
    ...(options.supportsTurnInterrupt === false ? {} : { interruptTurn }),
    answerPrompt: vi.fn(async ({ commit }) => commit()),
    setOption,
    ...(options.endedBeforeAcquire
      ? {
          endedBeforeAcquire: (_id: string, generation: string) =>
            generation === KEPT_ENDED_GENERATION
        }
      : {}),
    ...(options.rewind
      ? {
          rewind: options.rewind,
          rewindSupport: () => ({ supported: true as const }),
          prepareRewind: async ({ sessionId, beforeTurnId }) => {
            const record = getStore().getRecord(sessionId)!
            const threadId = activeProviderContext(record).head!.handle.nativeId
            const turns = (
              await readTestJournalSnapshot(
                host().collaboratorsForTests().sessions.get(sessionId)!.journal
              )
            ).submissions.flatMap(({ providerItemId }) => {
              const identity = providerItemId ? parseAgentJournalItemKey(providerItemId) : null
              return identity?.provider === 'codex' && identity.threadId === threadId
                ? [identity.turnId]
                : []
            })
            const index = turns.indexOf(beforeTurnId)
            return index === -1
              ? { ok: false as const, reason: 'invalid-target' as const }
              : {
                  ok: true as const,
                  revert: { threadId, beforeTurnId, keptTurnId: turns[index - 1] ?? null }
                }
          }
        }
      : {}),
    ...(options.recoverRewind ? { recoverRewind: options.recoverRewind } : {}),
    ...(options.windsDown
      ? {
          awaitStoppedRequestEnd: async (sessionId: string, stoppedAt: number) => {
            while (
              Date.now() < stoppedAt + QUEUED_RIG_STOP_GRACE_MS &&
              (await working(sessionId))
            ) {
              await new Promise((resolve) => setTimeout(resolve, 5))
            }
          }
        }
      : {})
  }

  async function working(sessionId: string): Promise<boolean> {
    return (await host().currentWork(sessionId))?.working() ?? false
  }

  const started = options.starting ? scripted : startsWhenPublished(scripted, host)
  const adapter = options.wrapAdapter?.(started) ?? started

  function finishCompact(): void {
    const { command } = compact.mock.calls.at(-1)![0]
    events!.appendLifecycleBatch!(
      `turn-completed:${command.clientMessageId}`,
      [
        {
          kind: 'item',
          identity: command.identity,
          body: { ...command.running, state: 'completed', outcome: 'success', completedAt: NOW },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      ],
      { lifecycle: true }
    )
  }

  function holdNextStart(): () => void {
    let release = (): void => {}
    startHold = new Promise<void>((resolve) => (release = resolve))
    return () => release()
  }

  function failNextStart(error: Error): void {
    startFailure = error
  }

  function providerEvents(): StructuredAgentSessionEventSink {
    if (!events) {
      throw new Error('no provider bound')
    }
    return events
  }

  return {
    adapter,
    proveOpen: () => proveOpen?.(),
    dispatch,
    starts,
    holdNextStart,
    failNextStart,
    compact,
    cancelTurn,
    interruptTurn,
    setOption,
    closeSession,
    releaseAcquisition,
    finishCompact,
    providerEvents
  }
}

export function eventually(assertion: () => void | Promise<void>): Promise<void> {
  return vi.waitFor(assertion, { timeout: 10_000 })
}

export type RigSendOptions = {
  internal?: true
  /** With internal: a host send of a person's words, as a bot room delivers one. */
  personsMessage?: true
  from?: AgentMessageSource
  /** With internal: what Orca writes on a message it delivers, such as a connector's. */
  origin?: AgentJournalMessageItem['origin']
  asker?: AgentJournalMessageItem['asker']
  typedBy?: AgentJournalMessageItem['typedBy']
  quoted?: AgentJournalMessageItem['quoted']
  skills?: AgentJournalMessageItem['skills']
  carried?: Readonly<Record<string, string>>
  optionsAgent?: 'claude' | 'codex'
  writtenBehindTurn?: true
  targetSelection?: StructuredAgentSessionTargetSelection
  /** The runtime fence the client last saw; the rig's first one otherwise. */
  fence?: number
  /** Another chat on the rig's host; the rig's own otherwise. */
  sessionId?: string
  imagePath?: string
}

export function rigMessage(text: string, options?: RigSendOptions): AgentJournalMessageItem {
  const message = hostTestMessage(text)
  return {
    ...message,
    ...(options?.imagePath
      ? { blocks: [...message.blocks, { type: 'image-ref', path: options.imagePath }] }
      : {}),
    ...(options?.from ? { from: options.from } : {}),
    ...(options?.origin ? { origin: options.origin } : {}),
    ...(options?.asker ? { asker: options.asker } : {}),
    ...(options?.typedBy ? { typedBy: options.typedBy } : {}),
    ...(options?.quoted ? { quoted: options.quoted } : {}),
    ...(options?.skills ? { skills: options.skills } : {})
  }
}

export function standInDispatch(
  dispatch: Parameters<typeof withInputOffer>[0],
  scripted = () => false
) {
  return withInputOffer(async (input) => {
    // A normal dispatch is observed at the write. Scripts can pause preparation or refuse it.
    if (!scripted()) {
      let response!: Promise<AgentSessionDispatchOutcome>
      await admitStructuredAgentSessionInput(input.admitFreshInput, () => {
        response = dispatch(input)
      })
      return response
    }
    let offered = false
    const admit = input.admitFreshInput
    const outcome = await dispatch({
      ...input,
      admitFreshInput: async (...args) => {
        const decision = await admit!(...args)
        if (decision.kind === 'sent') {
          offered = true
        }
        return decision
      }
    })
    if (
      !offered &&
      (outcome.state === 'unknown' || outcome.state === 'admitted' || outcome.state === 'accepted')
    ) {
      await admitStructuredAgentSessionInput(admit, () => {})
    }
    return outcome
  })
}
