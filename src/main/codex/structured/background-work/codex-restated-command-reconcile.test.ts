import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import { reconcileRestatedCodexCommands } from './codex-restated-command-reconcile'
import { restateKeptCodexBackgroundWork } from '../threads/codex-kept-turn-ordinals'
import {
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { ProviderRelayIdleStop } from '../../../daemon/provider-relay/provider-relay-idle-stop'
import { readProviderRelayDetachPolicy } from '../../../daemon/provider-relay/provider-relay-detach-policy'
import { CODEX_RELAY_WORK_MARKERS } from '../../app-server/codex-app-server-relay'

type Lists = Record<string, string[] | Error>

function rpc(lists: Lists) {
  const asked: string[] = []
  return {
    asked,
    request: async (method: string, params?: unknown) => {
      const { threadId } = params as { threadId: string }
      asked.push(`${method} ${threadId}`)
      const listed = lists[threadId] ?? []
      if (listed instanceof Error) {
        throw listed
      }
      return { data: listed.map((processId) => ({ processId })), nextCursor: null }
    }
  }
}

/** A background command (with its process) that outlived turn-1, plus one the daemon carried
 *  from an earlier turn that history no longer returns (so without a process id). */
function restated(): CodexBackgroundTaskTracker {
  const tracker = new CodexBackgroundTaskTracker('main')
  const dev = {
    type: 'commandExecution',
    id: 'dev',
    status: 'inProgress',
    source: 'unifiedExecStartup',
    processId: 'p-dev',
    command: 'npm run dev'
  }
  restateKeptCodexBackgroundWork(
    tracker,
    [{ threadId: 'main', turnId: 'turn-1', status: 'completed', items: [dev] }],
    [],
    [
      ['main', 'dev'],
      ['main', 'old']
    ]
  )
  return tracker
}

const IDLE_STOP_MS = 15 * 60_000

/** Whether the daemon's idle stop ends the agent once a quit hands it this chat's open work. */
async function idleStoppedAfterQuit(tracker: CodexBackgroundTaskTracker): Promise<boolean> {
  vi.useFakeTimers()
  let stopped = false
  const idle = new ProviderRelayIdleStop({
    attached: () => false,
    live: () => true,
    pendingCount: () => 0,
    unacked: () => [],
    stop: () => {
      stopped = true
    }
  })
  idle.arm(
    readProviderRelayDetachPolicy({
      idleStopMs: IDLE_STOP_MS,
      markers: CODEX_RELAY_WORK_MARKERS.markers,
      open: tracker.relayOpenWork(false)
    })
  )
  await vi.advanceTimersByTimeAsync(2 * IDLE_STOP_MS)
  idle.disarm()
  vi.useRealTimers()
  return stopped
}

const reconcile = (tracker: CodexBackgroundTaskTracker, lists: Lists, rootTurnRunning = false) =>
  reconcileRestatedCodexCommands(rpc(lists), tracker, {
    rootTurnRunning,
    timeoutMs: 1000,
    isCurrent: () => true
  })

describe('reconciling commands restated at a reattach', () => {
  afterEach(() => vi.useRealTimers())

  it('ends rows whose process Codex no longer runs, so the idle stop can stop the agent', async () => {
    const tracker = restated()
    expect(await idleStoppedAfterQuit(tracker)).toBe(false)

    expect(await reconcile(tracker, { main: [] })).toBe(true)

    expect(tracker.relayOpenWork(false).command).toEqual([])
    expect(tracker.state).toBeNull()
    expect(await idleStoppedAfterQuit(tracker)).toBe(true)
    // A replayed start can't bring an ended row back.
    tracker.observe({
      method: 'item/started',
      threadId: 'main',
      params: { item: { type: 'commandExecution', id: 'old', status: 'inProgress' } }
    })
    expect(tracker.relayOpenWork(false).command).toEqual([])
  })

  it('ends a row by its process id while another terminal still runs, and keeps one it cannot tell', async () => {
    const tracker = restated()
    expect(await reconcile(tracker, { main: ['p-other'] })).toBe(true)
    // `old` has no process id, and the thread still runs a terminal: it may be that one.
    expect(tracker.relayOpenWork(false).command).toEqual([['main', 'old']])
  })

  it('keeps every row when the list cannot prove a process gone', async () => {
    const cases: [string, Lists, boolean][] = [
      ['still listed', { main: ['p-dev', 'p-old'] }, false],
      ['timed out', { main: new CodexAppServerTimeoutError('timeout') }, false],
      ['unsupported', { main: new CodexAppServerUnsupportedError('method not found') }, false],
      ['failed', { main: new Error('pipe closed') }, false],
      ['turn running', { main: [] }, true]
    ]
    for (const [name, lists, rootTurnRunning] of cases) {
      const tracker = restated()
      const ended = await reconcile(tracker, lists, rootTurnRunning)
      expect({ name, ended, open: tracker.relayOpenWork(false).command }).toEqual({
        name,
        ended: false,
        open: [
          ['main', 'dev'],
          ['main', 'old']
        ]
      })
    }
  })
})
