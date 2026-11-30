import { agentSessionInstructionScope } from '../../../../runtime/agent-session/records/agent-session-instruction-scope'
import {
  hostTestCatalogReadOperation,
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestSendParams as sendParams,
  hostTestCancelParams,
  hostTestSubmission,
  resetHostTestOperationIds
} from './structured-agent-session-host-test-data.test-fixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi, type Mock } from 'vitest'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexProviderHandle } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionRecordStore } from '../../../../runtime/agent-session/records/agent-session-record-store'
import {
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { closeTestJournalHostDatabases } from '../../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter
} from '../../providers/structured-agent-session-adapter'
import {
  claudeAndCodexDeclared,
  NO_STRUCTURED_AGENTS
} from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { StructuredAgentSessionHost } from '../structured-agent-session-host'
import { createStructuredAgentSessionLogger } from '../structured-agent-session-logger'
import type { StructuredAgentSessionStartupLimits } from '../../startup/structured-agent-session-startup-attempt-contract'
import type { AgentSessionStartFailure } from '../../startup/structured-agent-session-start-failure'
import type { StructuredAgentSessionTurnContext } from '../../structured-agent-session-turn-context'
import { testAdapterStartupEnding } from '../../startup/testing/structured-agent-session-held-start.test-fixture'

export const CALLER = { callerKey: 'client-1' }

export const eventually = (assertion: () => void | Promise<void>, interval = 1): Promise<void> =>
  vi.waitFor(assertion, { timeout: 10_000, interval })

let activeBotHome = false
const INSTRUCTIONS = {
  botId: 'test-bot',
  standing: 'a'.repeat(64),
  digest: 'b'.repeat(64),
  text: 'Test bot policy.'
}
export function enableBotHome(): void {
  activeBotHome = true
}

let root: string
export let store: AgentSessionRecordStore
export let host: StructuredAgentSessionHost
export let acquire: Mock<StructuredAgentSessionAdapter['acquire']>
export let dispatch: Mock<StructuredAgentSessionAdapter['dispatch']>
export let closeSession: Mock<NonNullable<StructuredAgentSessionAdapter['closeSession']>>
let setOption: Mock<StructuredAgentSessionAdapter['setOption']>
export const providerOpen = vi.fn<NonNullable<StructuredAgentSessionAdapter['open']>>()
export const providerStarted: Mock = vi.fn()
export const recordLiveListing: Mock = vi.fn()
export const turnPlan = vi.fn<StructuredAgentSessionTurnContext['plan']>(async () => null)
/** What the turn context knows the agent holds; undefined saves no baseline. */
export const turnBaseline: Mock = vi.fn()
const openFailures = new Map<string, (error: Error) => void>()
const endings = new Map<string, AgentSessionStartFailure>()

const openGates = new Map<string, (model: string) => void>()
let hostNow = NOW

/** Moves the host's wall clock, as a sleep does, without running any timer. */
export function advanceHostWallClock(ms: number): void {
  hostNow += ms
}

export async function proveOpen(model = 'default'): Promise<void> {
  await eventually(() =>
    expect(openGates.has(`generation-${acquire.mock.calls.length}`)).toBe(true)
  )
  const generation = `generation-${acquire.mock.calls.length}`
  await proveGeneration(generation, model)
}

export async function proveGeneration(generation: string, model = 'default'): Promise<void> {
  openGates.get(generation)?.(model)
  openGates.delete(generation)
}

/** As an adapter whose open rejects with its own verdict for the current acquisition. */
export function failOpen(error: Error): void {
  const generation = `generation-${acquire.mock.calls.length}`
  openFailures.get(generation)?.(error)
  openFailures.delete(generation)
}

/** As an adapter seeing the current acquisition's own root exit. */
export function observeRootExit(): void {
  acquire.mock.calls.at(-1)?.[0].events?.observeRootExit?.()
}

/** As an adapter recording the current acquisition's unanswered death before it was ready. */
export function recordStartupEnding(): void {
  endings.set(`generation-${acquire.mock.calls.length}`, testAdapterStartupEnding())
}

export function acquisition(input: StructuredAgentSessionAcquireInput): AgentSessionAcquisition {
  return {
    process: {
      hostId: 'local',
      pid: 4242,
      processStartTimeMs: 1_700_000_000_000,
      spawnToken: input.spawnToken
    },
    acquisitionGeneration: `generation-${acquire.mock.calls.length}`,
    link: {
      linkId: `link-${input.fence}`,
      handle: codexProviderHandle(THREAD),
      origin: store.getRecord(SESSION)?.providerHandleChain.length ? 'resumed' : 'created',
      mintedAtFence: input.fence,
      observedAt: NOW
    }
  }
}

export const publishFirst: StructuredAgentSessionAdapter['acquire'] = async (input) =>
  acquisition(input)

type StartupHostOptions = {
  startupLimits?: Partial<StructuredAgentSessionStartupLimits>
  supportsGoals?: boolean
  botHome?: boolean
}

async function startHost({
  startupLimits,
  supportsGoals,
  botHome
}: StartupHostOptions = {}): Promise<void> {
  activeBotHome = botHome === true
  host = new StructuredAgentSessionHost({
    agents: supportsGoals ? claudeAndCodexDeclared() : NO_STRUCTURED_AGENTS,
    logger: createStructuredAgentSessionLogger(),
    store,
    adapter: {
      open: providerOpen,
      acquire,
      dispatch,
      closeSession,
      releaseAcquisition: vi.fn(async () => true),
      startupEnding: (_sessionId, generation) => endings.get(generation),
      cancelTurn: vi.fn(async () => ({ cancelled: false })),
      answerPrompt: vi.fn(async () => undefined),
      setOption
    },
    modelCatalog: {
      captureRead: hostTestCatalogReadOperation,
      snapshot: vi.fn(() => ({ origin: 'unknown' as const })),
      demand: vi.fn(async () => {}),
      prepareSaved: vi.fn(async () => ({ origin: 'unknown' as const })),
      captureSource: () => () => true,
      retireContext: vi.fn(),
      peek: () => null,
      read: vi.fn(async () => ({ origin: 'unknown' as const })),

      recordLiveListing,
      prewarm: vi.fn(async () => {}),
      stop: vi.fn(),
      providerStarted
    },
    journalDatabase: await openTestAgentSessionDatabase(root),
    isBotHome: () => activeBotHome,
    turnContext: {
      plan: turnPlan,
      instructionBaseline: turnBaseline,
      instructionSnapshot: () => (activeBotHome ? INSTRUCTIONS : null),
      instructionsCurrent: (record) => record.instructionPolicy?.standing === INSTRUCTIONS.standing
    },
    claimKeyId: 'key-1',
    mintSpawnToken: () => `spawn-${acquire.mock.calls.length}`,
    idleSweep: { intervalMs: 60 * 60_000, idleMs: () => 60 * 60_000 },
    ...(startupLimits === undefined ? {} : { startupLimits }),
    now: () => hostNow
  })
  const handleEvent = host.handleAdapterEvent.bind(host)
  host.handleAdapterEvent = async (event) => {
    // As an adapter: its own ending of this exact acquisition answers the open and the start.
    const ending =
      event.type === 'ended' && event.cause === 'unexpected-exit' && event.acquisitionGeneration
        ? testAdapterStartupEnding(event.failure)
        : undefined
    if (ending && event.type === 'ended') {
      endings.set(event.acquisitionGeneration, ending)
    }
    const result = await handleEvent(event)
    if (event.type === 'ended' && event.acquisitionGeneration) {
      openFailures.get(event.acquisitionGeneration)?.(
        ending ?? new Error('provider exited before open answered')
      )
      openFailures.delete(event.acquisitionGeneration)
    }
    return result
  }
}

export async function restartWith(
  next: StructuredAgentSessionAdapter['acquire'],
  options: StartupHostOptions = {}
): Promise<void> {
  await host.close(SESSION, 'evict')
  await host.flushAllStreamedEvents()
  providerOpen.mockClear()
  acquire.mockImplementation(next)
  closeSession.mockClear()
  await startHost(options)
  acquire.mockClear()
}

function provedInstructionOpen(generation: string, fence: number) {
  const record = store.getRecord(SESSION)!
  const link = {
    ...record.providerHandleChain.at(-1)!,
    linkId: `opened-${generation}`,
    mintedAtFence: fence
  }
  const account = '/home/dev/.codex'
  return {
    link,
    instructionContext: { account, digest: INSTRUCTIONS.digest, filesIncluded: true },
    instructionPolicy: {
      version: 1 as const,
      botId: INSTRUCTIONS.botId,
      standing: INSTRUCTIONS.standing,
      snapshot: INSTRUCTIONS.digest,
      scope: agentSessionInstructionScope(record, account),
      nativeId: link.handle.nativeId,
      operationId: `policy-${fence}`,
      generation,
      anchor: link.linkId,
      fence,
      state: 'delivered' as const
    }
  }
}

export function registerStartupAttemptHostTests(): void {
  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    })
    root = await mkdtemp(join(tmpdir(), 'orca-startup-attempt-'))
    resetHostTestOperationIds()
    hostNow = NOW
    providerStarted.mockReset()
    recordLiveListing.mockReset()
    turnPlan.mockReset().mockResolvedValue(null)
    turnBaseline.mockReset()
    openFailures.clear()
    openGates.clear()
    endings.clear()
    providerOpen.mockReset().mockImplementation(
      ({ acquisitionGeneration, fence }) =>
        new Promise((resolve, reject) => {
          openFailures.set(acquisitionGeneration!, reject)
          openGates.set(acquisitionGeneration!, (model) =>
            resolve({
              reportedOptions: { model, reportedPermissionMode: 'ask' },
              ...(activeBotHome ? provedInstructionOpen(acquisitionGeneration!, fence) : {})
            })
          )
        })
    )
    acquire = vi.fn(async (input) => acquisition(input))
    dispatch = vi.fn(async () => ({
      state: 'accepted' as const,
      providerIdentity: {
        provider: 'codex' as const,
        threadId: THREAD,
        turnId: `turn-${dispatch.mock.calls.length}`,
        ordinal: dispatch.mock.calls.length
      }
    }))
    closeSession = vi.fn(async () => true)
    setOption = vi.fn(async () => undefined)
    store = await openTestAgentSessionRecordStore(root)
    await startHost()
    expect(await host.attach(CALLER, hostTestAttachParams(null))).toMatchObject({ ok: true })
  })

  afterEach(async () => {
    try {
      await host.flushAllStreamedEvents()
      await closeTestJournalHostDatabases()
      await rm(root, { recursive: true, force: true })
    } finally {
      vi.useRealTimers()
    }
  })
}

export async function accept(text: string, clientOperationId?: string): Promise<string> {
  const params = sendParams(text, clientOperationId)
  expect(await host.send(CALLER, params)).toMatchObject({
    ok: true,
    value: { submission: { dispatchState: 'pending', handoverRecorded: true } }
  })
  return params.envelope.clientOperationId
}

export async function submission(id: string): Promise<AgentJournalSubmission | undefined> {
  return hostTestSubmission(host, id)
}

export async function heldBehindStart(text: string, interval = 0): Promise<string> {
  const id = await accept(text)
  await eventually(
    async () => expect(host.readStatusSummary(SESSION)?.hostExecutionPhase).toBe('starting'),
    interval
  )
  return id
}

export function stop() {
  return host.cancel(CALLER, hostTestCancelParams())
}
