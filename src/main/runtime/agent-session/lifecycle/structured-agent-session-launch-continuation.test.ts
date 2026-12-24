import { describe, expect, it, vi } from 'vitest'
import {
  continueStructuredAgentSessionsAtLaunch,
  StructuredAgentSessionLaunchContinuationOnce,
  type StructuredAgentSessionLaunchContinuationDeps
} from './structured-agent-session-launch-continuation'
import type { StructuredAgentSessionResumeCandidate } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-set'
import { structuredAgentSessionResumableSet } from '../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-set'
import {
  marker,
  record
} from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'

// What the last run cut and this start left is the same set the restart offer shows, whether or not
// this start continues on its own; only `automatic` says which.
function deps(resumeWorkOnRestart: boolean) {
  const continueAfterRestart = vi.fn(async () => ({ resumed: [], continued: [] }))
  const adoptCrashCuts = vi.fn(async () => 1)
  const launch: StructuredAgentSessionLaunchContinuationDeps = {
    restartResume: {
      adoptCrashCuts,
      continueAfterRestart,
      passOverAutomatic: async () => {},
      list: async () => [],
      listFailures: async () => []
    },
    store: {
      listHeldSessionIds: () => ['cut-chat'],
      replacedRuntime: () => ({ runtime: 'last-run', fence: 1, runtimeEnd: 'crash' })
    },
    startedAt: 2_000,
    previousRunStartedAt: async () => 1_000,
    resumeWorkOnRestart: () => resumeWorkOnRestart
  }
  return { launch, continueAfterRestart, adoptCrashCuts }
}

describe('continueStructuredAgentSessionsAtLaunch', () => {
  it('names the chats the last run cut with the setting off, continuing none', async () => {
    const { launch, continueAfterRestart } = deps(false)
    const settled = await continueStructuredAgentSessionsAtLaunch(launch)
    expect(settled.automatic).toBe(false)
    expect([...settled.cutByLastRun]).toEqual(['cut-chat'])
    expect(continueAfterRestart).not.toHaveBeenCalled()
  })

  it('names the same chats with the setting on when it continued none of them', async () => {
    const settled = await continueStructuredAgentSessionsAtLaunch(deps(true).launch)
    expect(settled.automatic).toBe(true)
    expect([...settled.cutByLastRun]).toEqual(['cut-chat'])
  })

  it('skips explicitly closed chats while preserving visible, background, and newer-Orca offers', async () => {
    const { launch, adoptCrashCuts } = deps(false)
    launch.store = {
      listHeldSessionIds: () => ['visible-chat', 'closed-chat', 'background-chat'],
      replacedRuntime: () => ({ runtime: 'last-run', fence: 1, runtimeEnd: 'crash' }),
      isSessionExplicitlyClosed: (id) => id === 'closed-chat'
    }

    const settled = await continueStructuredAgentSessionsAtLaunch(launch)
    expect(adoptCrashCuts).toHaveBeenCalledWith(
      [
        { sessionId: 'visible-chat', crashedRuntime: 'last-run' },
        { sessionId: 'background-chat', crashedRuntime: 'last-run' }
      ],
      2_000
    )
    expect([...settled.cutByLastRun]).toEqual(['visible-chat', 'background-chat'])

    const closedMarker = marker({ sessionId: 'closed-chat' })
    const newerMarker = marker({ sessionId: 'newer-chat' })
    const openMarker = marker({ sessionId: 'visible-chat' })
    const result = await structuredAgentSessionResumableSet({
      markers: [closedMarker, newerMarker, openMarker],
      getRecord: (sessionId) => ({ ...record(), sessionId }),
      supportsRecord: () => true,
      latestPrompt: () => 'continue',
      movedOn: () => false,
      savedByNewerOrca: (sessionId) => sessionId === 'newer-chat',
      isSessionClosed: (sessionId) => sessionId === 'closed-chat' || sessionId === 'newer-chat',
      leaseState: 'may-be-held'
    })
    expect(result.candidates.map((row) => row.sessionId)).toEqual(['visible-chat'])
    expect(result.superseded).toEqual([])
  })
})

it('answers each paired client once without taking the run from the window or another client', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the row's identity is compared.
  const row = { sessionId: 'cut-chat' } as StructuredAgentSessionResumeCandidate
  const { launch, continueAfterRestart } = deps(true)
  continueAfterRestart.mockImplementation(async (...args: unknown[]) => {
    const options = args[3]
    if (
      options &&
      typeof options === 'object' &&
      'onReserved' in options &&
      typeof options.onReserved === 'function'
    ) {
      options.onReserved([row])
    }
    return { resumed: [], continued: [] }
  })
  const once = new StructuredAgentSessionLaunchContinuationOnce()
  once.start(launch)
  await once.done
  once.markAnsweredFor('paired-device-a')

  expect(await once.takenBy('paired-device-a')).toEqual([])
  expect(await once.takenBy('paired-device-b')).toEqual([row])
  expect(await once.taken).toEqual([row])
  once.markAnswered()
  expect(await once.taken).toEqual([])
  expect(await once.takenBy('paired-device-b')).toEqual([row])
})
