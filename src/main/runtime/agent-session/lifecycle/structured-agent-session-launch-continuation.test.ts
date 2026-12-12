import { describe, expect, it, vi } from 'vitest'
import {
  continueStructuredAgentSessionsAtLaunch,
  type StructuredAgentSessionLaunchContinuationDeps
} from './structured-agent-session-launch-continuation'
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

  it('passes over offers and returns while the queue release is still starting agents', async () => {
    const { launch } = deps(true)
    const passOverAutomatic = vi.fn(async () => {})
    const [olderOffer] = (
      await structuredAgentSessionResumableSet({
        markers: [marker({ sessionId: 'older-offer-chat', recordedAt: 500 })],
        getRecord: (sessionId) => ({ ...record(), sessionId }),
        supportsRecord: () => true,
        latestPrompt: () => 'continue',
        movedOn: () => false,
        savedByNewerOrca: () => false,
        isSessionClosed: () => false,
        leaseState: 'may-be-held'
      })
    ).candidates
    launch.restartResume = {
      ...launch.restartResume,
      passOverAutomatic,
      list: async () => [olderOffer!]
    }
    // A chat's agent start held open for the whole test.
    const releaseRestartHolds = vi.fn((_skip: ReadonlySet<string>) => new Promise<void>(() => {}))
    launch.releaseRestartHolds = releaseRestartHolds

    const settled = await continueStructuredAgentSessionsAtLaunch(launch)

    expect(settled.automatic).toBe(true)
    expect(passOverAutomatic).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(releaseRestartHolds).toHaveBeenCalledOnce())
    // The cut chat and a chat whose offer an earlier launch recorded both wait for the person.
    expect([...releaseRestartHolds.mock.calls[0]![0]].sort()).toEqual([
      'cut-chat',
      'older-offer-chat'
    ])
  })
})
