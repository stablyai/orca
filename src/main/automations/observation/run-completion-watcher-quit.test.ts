import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '#shared/automations/history/automation-run'
import { markHostShuttingDown } from '../../host/host-shutdown-state'
import { startOrcadAutomations } from '../../orcad/host-runtime/orcad-automations'
import type { Store } from '../../persistence/loading-store/store'
import type { AgentTurnStatusRow } from '../../runtime/agent-state-rules/agent-turn-idle-verdict'
import { loadBotSubsystems } from '../../runtime/construction/bot-subsystems-slot'
import { publishHeadlessRuntimeGraph } from '../../runtime/session-graph/headless-runtime-graph'
import { registerBoundPty } from '../../runtime/terminal/layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { buildPtyTerminalWaitExitError } from '../../runtime/terminal/wait/terminal-wait-results'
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
  const pendingWaits: ((error: Error) => void)[] = []
  const rows: AgentTurnStatusRow[] = []
  let idle = false
  const host: AutomationRunTerminalHost = {
    getTerminalHandleForPaneKey: () => 'term-1',
    parts: {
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
    readRun: () => history.run,
    markDispatchResult: async (result) => {
      history.results.push(result)
      history.run = { ...history.run, status: result.status }
    },
    isHostQuitting: () => quitting
  })
  return {
    watcher,
    /** The native updater starts closing windows; preparing an install alone does not count. */
    startNativeUpdateInstall: () => {
      quitting = true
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
})

const TAB_ID = '11111111-1111-4111-8111-111111111111'
const LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PANE_KEY = `${TAB_ID}:${LEAF_ID}`

function backendAutomationStore(initial: AutomationRun) {
  let run = initial
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startOrcadAutomations reads only automation list/runs and commits updates.
  const store = {
    listAutomations: () => [],
    listAutomationRuns: () => [run],
    getBots: () => [],
    getSettings: () => ({}),
    automationChangeSelector: () => undefined,
    flushPendingOrThrowAsync: async () => {},
    parts: {
      automations: {
        updateAutomationRun: (result: AutomationDispatchResult) => {
          run = { ...run, status: result.status, error: result.error ?? null }
          return run
        }
      },
      googleTriggers: {
        listGoogleTriggers: () => []
      }
    }
  } as unknown as Store
  return {
    store,
    get run() {
      return run
    }
  }
}

async function flushAsync() {
  for (let i = 0; i < 6; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('startOrcadAutomations host quit handling', () => {
  it('keeps a live backend run dispatched on quit freeze, fails on non-quit close or real headless exit, and keeps it on headless shutdown', async () => {
    await loadBotSubsystems()

    const startWatched = (mode: 'desktop' | 'headless') => {
      const { runtime } = setupLayoutOwnerRuntime()
      registerBoundPty(runtime, 'pty-1', WORKTREE_ID, null, { tabId: TAB_ID, leafId: LEAF_ID })
      if (mode === 'desktop') {
        runtime.parts.graph.attachWindow(1)
        runtime.parts.graph.syncWindowGraph(1, {
          tabs: [
            {
              tabId: TAB_ID,
              worktreeId: WORKTREE_ID,
              title: 'T',
              activeLeafId: LEAF_ID,
              layout: null
            }
          ],
          leaves: [
            {
              tabId: TAB_ID,
              leafId: LEAF_ID,
              paneRuntimeId: 1,
              ptyId: 'pty-1',
              worktreeId: WORKTREE_ID
            }
          ]
        })
      } else {
        publishHeadlessRuntimeGraph(runtime.parts.graph)
      }
      const holder = backendAutomationStore({
        ...dispatchedRun(),
        workspaceId: WORKTREE_ID,
        terminalSessionId: TAB_ID,
        terminalPaneKey: PANE_KEY,
        terminalPtyId: 'pty-1'
      })
      const cleanups: (() => void)[] = []
      const unavailableUsage = async () => ({
        status: 'unavailable' as const,
        provider: null,
        model: null,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        reasoningOutputTokens: null,
        totalTokens: null,
        estimatedCostUsd: null,
        estimatedCostSource: null,
        providerSessionId: null,
        attribution: null,
        collectedAt: 0,
        unavailableReason: 'usage_not_enabled' as const,
        unavailableMessage: null
      })
      const usage = {
        claudeUsage: { getAutomationRunUsage: unavailableUsage },
        codexUsage: { getAutomationRunUsage: unavailableUsage }
      }
      const service = startOrcadAutomations(runtime, holder.store, usage, (fn) => cleanups.push(fn))
      return {
        runtime,
        holder,
        stop: () => {
          service.stop()
          for (const cleanup of cleanups) {
            cleanup()
          }
        }
      }
    }

    // Desktop backend quit: window graph closes after freezeForQuit -> run stays dispatched.
    const quitCase = startWatched('desktop')
    try {
      await flushAsync()
      quitCase.runtime.parts.window.windowOwnership.freezeForQuit()
      quitCase.runtime.parts.graph.graphLifecycle.markGraphUnavailable(1)
      await flushAsync()
      expect(quitCase.holder.run.status).toBe('dispatched')
    } finally {
      quitCase.stop()
    }

    // Desktop backend non-quit window close (or after veto): run is marked dispatch_failed.
    const closeCase = startWatched('desktop')
    try {
      await flushAsync()
      closeCase.runtime.parts.window.windowOwnership.freezeForQuit()
      closeCase.runtime.parts.window.windowOwnership.resumeAfterQuitAborted()
      closeCase.runtime.parts.graph.graphLifecycle.markGraphUnavailable(1)
      await flushAsync()
      expect(closeCase.holder.run.status).toBe('dispatch_failed')
    } finally {
      closeCase.stop()
    }

    // Headless serve: real terminal exit while not shutting down marks the run dispatch_failed.
    const exitCase = startWatched('headless')
    try {
      await flushAsync()
      const pty = exitCase.runtime.parts.records.ptysById.get('pty-1')!
      exitCase.runtime.parts.records.terminalIdentity.setPtyConnected(pty, false)
      pty.lastExitCode = 1
      pty.lastExitCause = { kind: 'exited', exitCode: 1 }
      for (const waiter of exitCase.runtime.parts.records.terminalWaiters.forPty('pty-1')) {
        exitCase.runtime.parts.records.terminalWaiters.remove(waiter)
        waiter.reject(buildPtyTerminalWaitExitError(pty))
      }
      await flushAsync()
      expect(exitCase.holder.run.status).toBe('dispatch_failed')
    } finally {
      exitCase.stop()
    }

    // Headless serve shutdown: surviving terminal whose wait rejects during shutdown stays dispatched.
    const shutdownCase = startWatched('headless')
    try {
      await flushAsync()
      markHostShuttingDown()
      shutdownCase.runtime.parts.records.terminalWaiters.rejectPty('pty-1', 'terminal_handle_stale')
      await flushAsync()
      expect(shutdownCase.holder.run.status).toBe('dispatched')
    } finally {
      shutdownCase.stop()
    }
  })
})
