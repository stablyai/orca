import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '#shared/automations/history/automation-run'
import type { AgentTurnStatusRow } from '../../runtime/agent-state-rules/agent-turn-idle-verdict'
import { AutomationRunCompletionWatcher } from './run-completion-watcher'
import {
  createRuntimeAutomationRunTerminalObserver,
  type AutomationRunTerminalHost
} from './runtime-terminal-run-observer'

const DISPATCHED_AT = 1_000

function dispatchedRun(): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Nightly',
    scheduledFor: DISPATCHED_AT,
    status: 'dispatched',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: 'tab-1',
    terminalPaneKey: 'tab-1:1',
    terminalPtyId: 'pty-1',
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: DISPATCHED_AT,
    dispatchedAt: DISPATCHED_AT,
    createdAt: DISPATCHED_AT
  }
}

type RunHistory = { run: AutomationRun; results: AutomationDispatchResult[] }

function freshHistory(): RunHistory {
  return { run: dispatchedRun(), results: [] }
}

/** One Orca process: its window graph, its view of the agent's status, and the run history it writes. */
function startOrca(history: RunHistory) {
  let graphAvailable = true
  let quitting = false
  const resume = Promise.withResolvers<void>()
  const pendingWaits: ((error: Error) => void)[] = []
  const rows: AgentTurnStatusRow[] = []
  let idle = false
  const host: AutomationRunTerminalHost = {
    parts: {
      records: { getTerminalHandleForPaneKey: () => (graphAvailable ? 'term-1' : null) },
      window: { canOpenRunTerminals: () => graphAvailable },
      queries: {
        readTerminal: async () => ({ tail: idle ? ['DONE', '$ '] : ['working'] })
      },
      input: {
        waitForTerminal: (_handle, options) => {
          if (!graphAvailable) {
            return Promise.reject(new Error('runtime_unavailable'))
          }
          if (idle) {
            return Promise.resolve({ satisfied: true })
          }
          return new Promise((_resolve, reject) => {
            pendingWaits.push(reject)
            options?.signal?.addEventListener('abort', () => reject(new Error('request_aborted')))
          })
        }
      }
    }
  }
  const watcher = new AutomationRunCompletionWatcher({
    observer: createRuntimeAutomationRunTerminalObserver(host, {
      getAgentStatusRowsForPane: () => rows,
      getAcceptedReply: () => undefined,
      subscribeStatusChanges: () => () => {},
      agentCommandsForRun: () => ['claude']
    }),
    getRunsSnapshot: () => [history.run],
    markDispatchResult: async (result) => {
      history.results.push(result)
      history.run = { ...history.run, status: result.status }
    },
    pendingQuitResume: () => (quitting ? resume.promise : undefined),
    isHostQuitting: () => quitting
  })
  return {
    watcher,
    /** The native updater starts closing windows; preparing an install alone does not count. */
    startNativeUpdateInstall: () => {
      quitting = true
    },
    cancelQuit: () => {
      quitting = false
      resume.resolve()
    },
    /** Electron closes the window graph, then drains microtasks before will-quit runs. */
    closeWindow: async () => {
      graphAvailable = false
      for (const reject of pendingWaits.splice(0)) {
        reject(new Error('terminal_handle_stale'))
      }
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve()
      }
    },
    agentFinished: () => {
      idle = true
      rows.push({ state: 'done', stateStartedAt: DISPATCHED_AT + 5_000 })
    }
  }
}

const settle = () => vi.runAllTimersAsync()

describe('AutomationRunCompletionWatcher across an Orca quit', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('leaves a run watched at quit for the next start, which completes it from the agent done', async () => {
    const history = freshHistory()
    const first = startOrca(history)
    first.watcher.watch(history.run)
    await settle()

    await first.closeWindow()
    first.watcher.dispose()
    await settle()
    expect(history.results).toEqual([])
    expect(history.run.status).toBe('dispatched')

    const second = startOrca(history)
    second.agentFinished()
    second.watcher.reconcileRetainedRuns([history.run])
    await settle()
    expect(history.results.map((result) => result.status)).toEqual(['completed'])
  })

  it('records a lost terminal when quit is cancelled after the wait rejected', async () => {
    const history = freshHistory()
    const orca = startOrca(history)
    orca.watcher.watch(history.run)
    await settle()
    orca.startNativeUpdateInstall()
    await orca.closeWindow()
    await settle()
    expect(history.run.status).toBe('dispatched')

    orca.cancelQuit()
    await settle()
    expect(history.run.status).toBe('dispatch_failed')
    expect(history.results.at(-1)?.notStarted).toBeUndefined()
    orca.watcher.dispose()
  })

  it('marks a stranded dispatching terminal run with notStarted so unconfirmed prompt delivery is preserved', async () => {
    const history = freshHistory()
    history.run = { ...history.run, status: 'dispatching', launchedAt: DISPATCHED_AT }
    const orca = startOrca(history)
    await orca.closeWindow()
    orca.watcher.reconcileRetainedRuns([history.run])
    orca.watcher.markTerminalSurfaceReady()
    await settle()

    expect(history.results.at(-1)).toMatchObject({
      status: 'dispatch_failed',
      notStarted: true
    })
    orca.watcher.dispose()
  })
})
