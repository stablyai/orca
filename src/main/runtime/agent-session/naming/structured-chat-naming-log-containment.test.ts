import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { providerDiagnosticOf } from '#shared/agent-session/failures/agent-session-failure'
import { redactString } from '#shared/observability/redactor'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  captureProductionLogs,
  expectWrite,
  type ProductionLogCapture
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-log-capture.test-support'
import {
  generateConversationNameFromContext,
  resolveCommitMessageSettings
} from '../../../text-generation/commit-message-text-generation'
import {
  ALL_MARKERS,
  expectNoMarkers,
  MARKERS
} from '../../../text-generation/failures/failure-log-containment.test-support'
import { chatNamingAgentTarget } from './structured-chat-naming-agent-launch'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { AcpAgentExitedError } from '../../../acp/transport/acp-errors'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { createStructuredChatNamingHandler } from '../../../native-chat/structured-chat-naming'
import { structuredChatNamingDeps } from './structured-chat-naming-runtime'

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: vi.fn()
}))
vi.mock('../../../text-generation/commit-message-text-generation', () => ({
  generateConversationNameFromContext: vi.fn(),
  resolveCommitMessageSettings: vi.fn()
}))
vi.mock('./structured-chat-naming-agent-launch', () => ({ chatNamingAgentTarget: vi.fn() }))
vi.mock('../../../agent-hooks/first-work/first-work-generation-target', () => ({
  resolveGenerationTarget: vi.fn()
}))

const SCOPE = 'conversation-name'
const THROWN = 'Chat name generation failed'
const RETURNED = 'Chat name generation returned a failure'
const NATIVE = 'Native chat naming failed'

const ENGINE_ERROR = `${MARKERS.label} could not name the chat: ${MARKERS.err}`
const FAILURE_OUTPUT = {
  label: MARKERS.label,
  exitCode: 1,
  stdout: MARKERS.out,
  stderr: MARKERS.err
}
const FIRST_PROMPT = `fix the login button ${MARKERS.msg}`

function namingRecord(sessionId: string, provider = 'claude'): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only these record fields
  return {
    sessionId,
    provider,
    accountHome: null,
    conversationName: 'Seed',
    location: { workspaceId: 'ws-1', wslDistro: null }
  } as never
}

function agentExitedError(): AcpAgentExitedError {
  const stderr = `agent stderr ${MARKERS.stderr} ${MARKERS.msg}`
  return new AcpAgentExitedError(stderr, stderr)
}

type NamingStep = 'thrown' | 'engine-failure' | 'engine-canceled' | 'native-exit'

function namingHarness(logger: StructuredAgentSessionLogger, clock: { now: number }) {
  const records = new Map<string, AgentSessionRecord>()
  const steps = new Map<string, NamingStep>()
  let settled = 0
  const runtimeDeps = structuredChatNamingDeps(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these settings fall back to defaults
    () => ({ getSettings: () => ({}) }) as never,
    {
      resolveWorkspace: async () => ({ path: '/repo', executionHostId: LOCAL_EXECUTION_HOST_ID }),
      resolveNamingEnvironment: async () => ({}),
      getAgentEnvResolvers: () => undefined,
      workerTaskTitle: () => null,
      retitleOpenTab: () => {}
    },
    logger
  )
  const naming = createStructuredChatNamingHandler({
    ...runtimeDeps,
    getStore: () => ({
      getRecord: (sessionId) => records.get(sessionId) ?? null,
      compareAndSetConversationName: async () => null,
      setUserConversationName: async () => {
        throw new Error('not used')
      }
    }),
    getSettings: () => ({}),
    readFirstPrompt: async () => FIRST_PROMPT,
    readJournalFirstPrompt: async () => FIRST_PROMPT,
    now: () => clock.now,
    wait: async () => {},
    onNamed: () => {},
    generate: async (record, firstPrompt, shouldExecute) => {
      try {
        if (steps.get(record.sessionId) === 'thrown') {
          throw new Error(MARKERS.msg, { cause: new Error(MARKERS.nest) })
        }
        return await runtimeDeps.generate(record, firstPrompt, shouldExecute)
      } finally {
        settled += 1
      }
    },
    logger
  })

  async function run(sessionId: string, step: NamingStep): Promise<void> {
    records.set(sessionId, namingRecord(sessionId, step === 'native-exit' ? 'grok' : 'claude'))
    steps.set(sessionId, step)
    vi.mocked(generateConversationNameFromContext).mockResolvedValue(
      step === 'engine-canceled'
        ? { success: false, canceled: true, error: 'Generation canceled.' }
        : { success: false, error: ENGINE_ERROR, failureOutput: FAILURE_OUTPUT }
    )
    const before = settled
    naming.regenerate(sessionId)
    await vi.waitFor(() => {
      if (settled !== before + 1 || naming.activeSessionIds().length > 0) {
        throw new Error('naming still running')
      }
    })
  }

  return { naming, run }
}

beforeEach(() => {
  const generateText = vi.fn(() => Promise.reject(agentExitedError()))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming reads only the adapter's generateText
  vi.mocked(getStructuredAgentSessionHost).mockReturnValue({
    deps: { adapter: { generateText } }
  } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: naming passes params through to the mocked engine
  vi.mocked(resolveCommitMessageSettings).mockReturnValue({ ok: true, params: {} } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked engine ignores the target
  vi.mocked(chatNamingAgentTarget).mockResolvedValue({ kind: 'local', cwd: '/repo' } as never)
})
afterEach(() => vi.clearAllMocks())

const SESSION_A = `${MARKERS.session}-a`
const SESSION_B = `${MARKERS.session}-b`

describe('chat naming logs through the production logger', () => {
  let capture: ProductionLogCapture
  beforeEach(() => {
    capture = captureProductionLogs()
  })
  afterEach(() => {
    capture.restore()
    expectNoMarkers([...capture.records, ...capture.calls])
  })

  it('keeps each failure distinct and suppresses repeats across sessions', async () => {
    for (const marker of ALL_MARKERS) {
      expect(redactString(marker)).toBe(marker)
    }
    expect(providerDiagnosticOf(agentExitedError())?.text).toContain(MARKERS.stderr)
    const { run, naming } = namingHarness(capture.logger, capture.clock)
    await run(SESSION_A, 'engine-canceled')
    expect(capture.calls).toHaveLength(0)
    expect(capture.records).toHaveLength(0)

    await run(SESSION_A, 'engine-failure')
    expect(naming.failureOutput(SESSION_A)).toContain(MARKERS.err)
    await run(SESSION_B, 'engine-failure')
    await run(SESSION_A, 'thrown')
    await run(SESSION_B, 'native-exit')
    expect(capture.records).toHaveLength(3)
    expect(capture.calls).toHaveLength(3)
    expectWrite(capture, 0, SCOPE, RETURNED)
    expectWrite(capture, 1, SCOPE, THROWN)
    expectWrite(capture, 2, SCOPE, NATIVE)

    capture.clock.now = 300_000
    await run(SESSION_A, 'engine-failure')
    expectWrite(capture, 3, SCOPE, RETURNED, 1)
  })

  it('keeps the fallback safe when the console throws', async () => {
    const loggerError = new Error('console unavailable')
    vi.mocked(console.warn).mockImplementationOnce(() => {
      throw loggerError
    })
    await namingHarness(capture.logger, capture.clock).run(SESSION_A, 'engine-failure')
    expect(capture.calls).toStrictEqual([
      {
        level: 'warn',
        args: [`[agent-session] ${RETURNED}`, { scope: SCOPE, loggerError }]
      }
    ])
  })
})
