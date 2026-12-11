import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { StructuredAgentSessionRestartCut } from '../../../../native-chat/agent-session-wire/recovery/structured-agent-session-restart-resume-contract'
import type { RestartWorkerStopReportDeps } from './restart-worker-stop-report'
import type { TerminalWorkerTurnStops } from './terminal-worker-turn-stops'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
import { listUndecidedWorkerRests } from '../../db/worker-presence/worker-presence-store'
import { WorkerBackgroundWaits } from './worker-background-waits'
import { QuietWaitReports } from './worker-quiet-wait-reports'
import { QUIET_WAIT_NOTICE_AFTER_MS } from './worker-quiet-wait-notice'
import {
  MINUTE,
  QuietWaitHost,
  TURN_END,
  TURN_START,
  heldRow
} from './worker-quiet-wait.test-fixture'

// Three chat workers, each waiting on its own background task from the same turn end.
const SESSIONS = ['3', '4', '5'].map((n) =>
  createOrcaSessionId(
    () => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`
  )
)
const GRACE_END = TURN_END + QUIET_WAIT_NOTICE_AFTER_MS
const NO_OFFERS = Promise.resolve(new Map<string, StructuredAgentSessionRestartCut>())
const UNSEEN = 'has not seen its chat again'

function chatHeld(session: string, lead?: number) {
  const { turnStartedAt, ...row } = heldRow(TURN_END, {
    paneKey: chatPaneKey(session),
    tabId: structuredAgentSessionTabId(session),
    structuredHost: 'owned',
    backgroundCommands: ['sleep 1800 && tail -n 50 soak.log'],
    lastAssistantMessage: 'Soak launched in the background.',
    ...(lead === undefined
      ? {}
      : {
          workingMode: undefined,
          backgroundCommands: undefined,
          lastAssistantMessage: undefined,
          mainAgent: { state: 'working' as const, stateStartedAt: lead }
        })
  })
  void turnStartedAt
  return row
}

describe('quiet-wait notices for waits a restart sweep left unarmed', () => {
  let host: QuietWaitHost
  let dispatches: string[]

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(TURN_START)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    host = new QuietWaitHost()
    dispatches = SESSIONS.map(
      (session) =>
        host.db.createDispatchContext({
          taskId: host.db.createTask({ spec: 'soak the rig', runId: host.runId }).id,
          assigneeHandle: formatOrcaSessionAddress(session),
          creator: { kind: 'system' },
          maxDepth: Number.MAX_SAFE_INTEGER
        }).id
    )
    // Each chat's turn ends silently in its wait, and Orca records it.
    const orca = host.startOrca()
    for (const session of SESSIONS) {
      observeChatWorkerWorking(session, host.deps())
      host.post(orca, chatHeld(session, TURN_START), { from: 'done', to: 'working' })
    }
    vi.setSystemTime(TURN_END)
    for (const session of SESSIONS) {
      host.post(orca, chatHeld(session))
    }
    host.timers.forEach((t) => (t.cancelled = true))
  })

  afterEach(() => {
    host.close()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  /** A restart that finds no chat's row: nothing seeds a notice; only the sweep arms them. */
  function restart(
    at: number,
    offers: Promise<ReadonlyMap<string, StructuredAgentSessionRestartCut>>,
    failing: (orca: TerminalWorkerTurnStops) => Partial<RestartWorkerStopReportDeps>
  ) {
    vi.setSystemTime(at)
    return host.restart(
      Object.fromEntries(SESSIONS.map((session) => [chatPaneKey(session), null])),
      'incarnation_2',
      {
        cutByLastRun: new Set(),
        lineageRoot: (sessionId) => sessionId,
        open: () => Promise.resolve(),
        lastOutput: () => undefined,
        offeredCuts: () => offers,
        cutOf: () => Promise.resolve(null)
      },
      () => {},
      failing
    )
  }

  function expectThreeAtGraceEnd(): void {
    host.advanceTo(GRACE_END - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(GRACE_END)
    const notices = host.quietNotices()
    expect(notices).toHaveLength(3)
    expect(notices.every((n) => n.body.includes(UNSEEN))).toBe(true)
  }

  it('arms the other waits when one fails to arm, and that one again', async () => {
    let failed = false
    await restart(TURN_END + 5 * MINUTE, NO_OFFERS, (orca) => ({
      armBackgroundWait: (dispatchId) => {
        if (dispatchId === dispatches[1] && !failed) {
          failed = true
          throw new Error('SQLITE_BUSY')
        }
        orca.backgroundWaits.custody.arm(host.db, dispatchId)
      }
    }))
    expect(failed).toBe(true)
    expectThreeAtGraceEnd()
  })

  it('tries a wait whose arm keeps failing again in 5 minutes', async () => {
    let failures = 0
    await restart(TURN_END + 5 * MINUTE, NO_OFFERS, (orca) => {
      const arm = orca.backgroundWaits.arm.bind(orca.backgroundWaits)
      vi.spyOn(orca.backgroundWaits, 'arm').mockImplementation((db, dispatchId) => {
        // The sweep's arm and the re-arm as it settles both fail.
        if (dispatchId === dispatches[1] && failures < 2) {
          failures += 1
          throw new Error('SQLITE_BUSY')
        }
        arm(db, dispatchId)
      })
      return {}
    })
    expect(failures).toBe(2)
    host.advanceTo(TURN_END + 10 * MINUTE)
    expectThreeAtGraceEnd()
  })

  it('arms the waits after the first when the sweep throws once it is armed', async () => {
    const armed: string[] = []
    let throwNext = false
    const read = host.db.getDispatchContextById.bind(host.db)
    vi.spyOn(host.db, 'getDispatchContextById').mockImplementation((id) => {
      if (throwNext) {
        throwNext = false
        throw new Error('SQLITE_BUSY')
      }
      return read(id)
    })
    await expect(
      restart(TURN_END + 5 * MINUTE, NO_OFFERS, (orca) => ({
        armBackgroundWait: (dispatchId) => {
          orca.backgroundWaits.custody.arm(host.db, dispatchId)
          armed.push(dispatchId)
          // The sweep's next read, of this first wait's session, throws.
          throwNext = armed.length === 1
        }
      }))
    ).rejects.toThrow('SQLITE_BUSY')
    expect(armed).toHaveLength(1)
    expectThreeAtGraceEnd()
  })

  it('arms every wait by the bound when the sweep never reports back', () => {
    const restartedAt = TURN_END + 2 * MINUTE
    void restart(restartedAt, new Promise(() => {}), () => ({}))
    // Only the bound's own timer stands: no notice is armed until it fires.
    host.advanceTo(restartedAt + 10 * MINUTE - 1)
    expect(host.timers.filter((t) => !t.cancelled)).toHaveLength(1)
    host.advanceTo(restartedAt + 10 * MINUTE)
    expectThreeAtGraceEnd()
  })
  it('leaves a wait the restart resume took over to it, by the bound too', () => {
    const restartedAt = TURN_END + 2 * MINUTE
    void restart(restartedAt, new Promise(() => {}), () => ({
      resuming: (dispatchId) => dispatchId === dispatches[1]
    }))
    host.advanceTo(restartedAt + 10 * MINUTE)
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toHaveLength(2)
  })

  /** As production restarts: the sweep waits on `prerequisite` first, bounded from then. */
  function restartAfter(
    at: number,
    prerequisite: Promise<unknown>,
    overrides: (orca: TerminalWorkerTurnStops) => Partial<RestartWorkerStopReportDeps> = () => ({}),
    restoringMs = 0
  ) {
    vi.setSystemTime(at)
    return host.restartAfter(
      prerequisite,
      Object.fromEntries(SESSIONS.map((session) => [chatPaneKey(session), null])),
      {
        cutByLastRun: new Set(),
        lineageRoot: (sessionId) => sessionId,
        open: () => Promise.resolve(),
        lastOutput: () => undefined,
        offeredCuts: () => NO_OFFERS,
        cutOf: () => Promise.resolve(null)
      },
      overrides,
      restoringMs
    )
  }

  const liveTimers = () => host.timers.filter((t) => !t.cancelled)

  it('arms the waits by the bound while a prerequisite never settles, but a resumed one', () => {
    const restartedAt = TURN_END + 2 * MINUTE
    void restartAfter(restartedAt, new Promise(() => {}), () => ({
      resuming: (dispatchId) => dispatchId === dispatches[1]
    }))
    // Only the bound's own timer stands while the prerequisite is pending.
    host.advanceTo(restartedAt + 10 * MINUTE - 1)
    expect(liveTimers().map((t) => t.at)).toEqual([restartedAt + 10 * MINUTE])
    host.advanceTo(restartedAt + 10 * MINUTE)
    host.advanceTo(GRACE_END - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(GRACE_END)
    expect(host.quietNotices()).toHaveLength(2)
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toHaveLength(2)
  })

  it('arms the waits at once when a prerequisite fails, their notices held to the bound', async () => {
    const restartedAt = TURN_END + 10 * MINUTE
    await expect(
      restartAfter(restartedAt, Promise.reject(new Error('restoration failed')))
    ).rejects.toThrow('restoration failed')
    // Armed now, each by its own timer; the bound's timer is gone.
    expect(liveTimers()).toHaveLength(3)
    host.advanceTo(GRACE_END)
    host.advanceTo(restartedAt + 10 * MINUTE - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(restartedAt + 10 * MINUTE)
    expect(host.quietNotices()).toHaveLength(3)
  })

  it('arms the notices at the bound, and the waits whole once a late prerequisite settles', async () => {
    const arm = vi.spyOn(WorkerBackgroundWaits.prototype, 'arm')
    const restore = vi.spyOn(QuietWaitReports.prototype, 'restore')
    const restartedAt = TURN_END + 2 * MINUTE
    let settle: () => void = () => {}
    const restarting = restartAfter(restartedAt, new Promise<void>((resolve) => (settle = resolve)))
    host.advanceTo(restartedAt + 10 * MINUTE)
    expect(arm).not.toHaveBeenCalled()
    expect(restore.mock.calls.map((call) => call[3])).toEqual(['early', 'early', 'early'])
    host.advanceTo(restartedAt + 11 * MINUTE)
    settle()
    await restarting
    expect(arm).toHaveBeenCalledTimes(3)
    expectThreeAtGraceEnd()
    // The sweep's arm took each early notice over: each rest is settled with its notice.
    expect([...listUndecidedWorkerRests(host.db)]).toEqual([])
    host.advanceTo(TURN_END + 120 * MINUTE)
    expect(host.quietNotices()).toHaveLength(3)
  })

  it('arms each notice once though the prerequisite fails after the bound', async () => {
    const restore = vi.spyOn(QuietWaitReports.prototype, 'restore')
    const restartedAt = TURN_END + 2 * MINUTE
    let fail: (error: Error) => void = () => {}
    const restarting = restartAfter(restartedAt, new Promise<void>((_, reject) => (fail = reject)))
    host.advanceTo(restartedAt + 10 * MINUTE)
    fail(new Error('restoration failed'))
    await expect(restarting).rejects.toThrow('restoration failed')
    expect(restore).toHaveBeenCalledTimes(3)
    expectThreeAtGraceEnd()
  })

  it('leaves no bound timer once the prerequisite and the sweep settle', async () => {
    const restartedAt = TURN_END + 2 * MINUTE
    let settle: () => void = () => {}
    const restarting = restartAfter(restartedAt, new Promise<void>((resolve) => (settle = resolve)))
    expect(liveTimers().map((t) => t.at)).toEqual([restartedAt + 10 * MINUTE])
    settle()
    await restarting
    // Only the three waits' own timers, at their due time.
    expect(liveTimers().map((t) => t.at)).toEqual([GRACE_END, GRACE_END, GRACE_END])
    expectThreeAtGraceEnd()
    expect(liveTimers()).toEqual([])
  })

  it('bounds the custody from the first wait on the sweep, not from startup', () => {
    // Overdue waits; restoration runs 5 minutes before the start waits on the sweep.
    const builtAt = TURN_END + 20 * MINUTE
    void restartAfter(builtAt, new Promise(() => {}), () => ({}), 5 * MINUTE)
    const bound = builtAt + 15 * MINUTE
    expect(liveTimers().map((t) => t.at)).toEqual([bound])
    host.advanceTo(bound)
    // Armed at the bound; each restored wait settles 30 seconds before its notice.
    host.advanceTo(bound + 30_000 - 1)
    expect(host.quietNotices()).toEqual([])
    host.advanceTo(bound + 30_000)
    expect(host.quietNotices()).toHaveLength(3)
  })
})
