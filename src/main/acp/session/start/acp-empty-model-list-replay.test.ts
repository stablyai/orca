import { expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import type { StructuredAgentSessionAttachContext } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach-context'
import { StructuredAgentSessionAcquireAborts } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-acquire-aborts'
import { registerStructuredAgentSessionStart } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-attempts'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { StructuredAgentSessionStartFlights } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-flight'
import { StructuredAgentSessionStartupAttempts } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-startup-attempt'
import { assertAcpOpenModelList } from '../../options/acp-resume-cursor-sync'

const GROUP_MEMBER = 'bot-group-member-room1-bot1'

function emptyModelFailure(
  sessionId: string,
  agent: Parameters<typeof assertAcpOpenModelList>[0]['agent'] = 'antigravity'
) {
  try {
    assertAcpOpenModelList(
      { agent, dialect: ANTIGRAVITY_LAUNCH_SPEC.dialect },
      false,
      { read: () => ({ models: [], current: {} }) },
      sessionId
    )
  } catch (error) {
    if (error instanceof AgentSessionStartFailure) {
      return error
    }
    throw error
  }
  throw new Error('an open with no models was accepted')
}

/** Starts a send whose every process lists no models; returns the outcome and processes started. */
async function sendWithoutModels(failure: AgentSessionStartFailure, exitProven: boolean) {
  const session: { journal: object; lastEndedChild?: object } = {
    journal: {
      reads: { submission: async () => ({ handoverRecorded: true, dispatchState: 'pending' }) },
      settleStartFailure: async () => {}
    }
  }
  const startFlights = new StructuredAgentSessionStartFlights()
  const startupAttempts = new StructuredAgentSessionStartupAttempts({
    expire: () => {},
    limits: { ceilingMs: 60_000 },
    now: () => 0
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the start flight reads only these collaborators.
  const context = {
    runtimeState: {
      startFlights,
      startupAttempts,
      acquireAborts: new StructuredAgentSessionAcquireAborts()
    },
    sessions: new Map([[GROUP_MEMBER, session]]),
    serialize: <T>(_id: string, task: () => Promise<T>) => task(),
    deps: {
      logger: { warn: () => {}, error: () => {} },
      adapter: {},
      store: { getRecord: () => {} }
    },
    tasks: { trackAttach: () => {} },
    publishStatus: () => {}
  } as unknown as StructuredAgentSessionAttachContext
  const run = vi.fn(async (_lock: unknown, attemptId: string) => {
    const child = { generation: `generation-${run.mock.calls.length}`, fence: 1 }
    startupAttempts.published(GROUP_MEMBER, attemptId, child)
    startFlights.published(GROUP_MEMBER, child)
    session.lastEndedChild = exitProven ? { ...child, rootGone: true } : undefined
    startupAttempts.failed(GROUP_MEMBER, child, failure)
    return { ok: true as const }
  })
  const outcome = await registerStructuredAgentSessionStart(context, GROUP_MEMBER, 'message-1', run)
  return { outcome, processes: run.mock.calls.length }
}

it.each([
  { start: 'a group member whose process ended', exitProven: true, processes: 2 },
  { start: 'a group member whose process may still run', exitProven: false, processes: 1 }
])('starts $processes process(es) for $start', async ({ exitProven, processes }) => {
  const result = await sendWithoutModels(emptyModelFailure(GROUP_MEMBER), exitProven)
  expect(result.processes).toBe(processes)
  expect(result.outcome).toMatchObject({
    ok: false,
    failure: { kind: 'startFailed' },
    retry: false
  })
})

it('keeps the failure final for other chats and agents', () => {
  for (const failure of [emptyModelFailure('chat-1'), emptyModelFailure(GROUP_MEMBER, 'grok')]) {
    expect(failure).toMatchObject({ retry: 'never', replayOnce: undefined })
  }
})
