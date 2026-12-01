import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexBackgroundTaskTracker } from './codex-background-task-tracker'
import { reconcileRestatedCodexCommands } from './codex-restated-command-reconcile'
import { restateKeptCodexBackgroundWork } from '../threads/codex-kept-turn-ordinals'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  CodexAppServerTimeoutError,
  CodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { ProviderRelayIdleStop } from '../../../daemon/provider-relay/provider-relay-idle-stop'
import { readProviderRelayDetachPolicy } from '../../../daemon/provider-relay/provider-relay-detach-policy'
import { CODEX_RELAY_WORK_MARKERS } from '../../app-server/codex-app-server-relay'

type Listed = { processId: string; itemId?: string }[]

const DEV = {
  type: 'commandExecution',
  id: 'dev',
  status: 'inProgress',
  source: 'unifiedExecStartup',
  processId: 'p-dev',
  command: 'npm run dev'
}

/** A background command (with its process) that outlived turn-1, plus one the daemon carried
 *  from an earlier turn that history no longer returns (so without a process id or turn). */
function restated(): CodexBackgroundTaskTracker {
  const tracker = new CodexBackgroundTaskTracker('main')
  restateKeptCodexBackgroundWork(
    tracker,
    [{ threadId: 'main', turnId: 'turn-1', status: 'completed', items: [DEV] }],
    [],
    [
      ['main', 'dev'],
      ['main', 'old']
    ]
  )
  return tracker
}

const open = (tracker: CodexBackgroundTaskTracker) => tracker.relayOpenWork(false).command

function reconcile(
  tracker: CodexBackgroundTaskTracker,
  listed: Listed | Error,
  /** Runs as the list is read, before its answer lands. */
  meanwhile?: () => void
) {
  const rpc = {
    request: async () => {
      meanwhile?.()
      if (listed instanceof Error) {
        throw listed
      }
      return { data: listed, nextCursor: null }
    }
  }
  return reconcileRestatedCodexCommands(rpc, tracker, { timeoutMs: 1000, isCurrent: () => true })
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

describe('reconciling commands restated at a reattach', () => {
  afterEach(() => vi.useRealTimers())

  it('ends rows and transcript cards Codex no longer runs, so the idle stop can stop the agent', async () => {
    const rows = new Map<string, unknown>()
    const translator = createCodexJournalTranslator({
      sessionId: 's',
      primaryThreadId: () => 'main',
      sink: {
        appendItem: (identity, body) => rows.set(agentJournalItemKey(identity), body),
        appendTombstone: (identity) => rows.delete(agentJournalItemKey(identity)),
        publish: () => {}
      }
    })
    const [card] = translator.seedRunningItems('main', 'turn-1', [DEV])
    const tracker = restated()
    expect(await idleStoppedAfterQuit(tracker)).toBe(false)

    const ended = await reconcile(tracker, [])
    translator.settleGoneCommands(ended)

    expect(ended).toEqual([
      { threadId: 'main', itemId: 'dev' },
      { threadId: 'main', itemId: 'old' }
    ])
    expect(open(tracker)).toEqual([])
    expect(tracker.state).toBeNull()
    expect(rows.get(agentJournalItemKey(card!))).toMatchObject({
      kind: 'tool-call',
      state: 'failed',
      endedAs: 'interrupted'
    })
    expect(await idleStoppedAfterQuit(tracker)).toBe(true)
    // A replayed start can't bring an ended row back.
    tracker.observe({
      method: 'item/started',
      threadId: 'main',
      params: { item: { type: 'commandExecution', id: 'old', status: 'inProgress' } }
    })
    expect(open(tracker)).toEqual([])
  })

  it('matches by the item Codex names, and by process id only when an older Codex names none', async () => {
    const byItem = restated()
    await reconcile(byItem, [{ processId: 'p-new', itemId: 'dev' }])
    expect(open(byItem)).toEqual([['main', 'dev']])

    const byProcess = restated()
    await reconcile(byProcess, [{ processId: 'p-other' }])
    // `old` has no process id, and the thread still runs a terminal: it may be that one.
    expect(open(byProcess)).toEqual([['main', 'old']])
  })

  it('keeps every row when the list cannot prove a process gone', async () => {
    const cases: [string, Listed | Error][] = [
      [
        'still listed',
        [
          { processId: 'p-dev', itemId: 'dev' },
          { processId: 'p-old', itemId: 'old' }
        ]
      ],
      ['timed out', new CodexAppServerTimeoutError('timeout')],
      ['unsupported', new CodexAppServerUnsupportedError('method not found')],
      ['failed', new Error('pipe closed')]
    ]
    for (const [name, listed] of cases) {
      const tracker = restated()
      const ended = await reconcile(tracker, listed)
      expect({ name, ended, open: open(tracker) }).toEqual({
        name,
        ended: [],
        open: [
          ['main', 'dev'],
          ['main', 'old']
        ]
      })
    }
  })

  it('checks a command that outlived its turn while a new turn runs, but not one that may belong to it', async () => {
    const startTurn = (tracker: CodexBackgroundTaskTracker) =>
      tracker.observe({
        method: 'turn/started',
        threadId: 'main',
        params: { turn: { id: 'turn-2' } }
      })

    const running = restated()
    startTurn(running)
    expect(await reconcile(running, [])).toEqual([{ threadId: 'main', itemId: 'dev' }])
    expect(open(running)).toEqual([['main', 'old']])

    // A turn that starts while the list is read is honoured as the answer lands.
    const meanwhile = restated()
    expect(await reconcile(meanwhile, [], () => startTurn(meanwhile))).toEqual([
      { threadId: 'main', itemId: 'dev' }
    ])
    expect(open(meanwhile)).toEqual([['main', 'old']])
  })
})
