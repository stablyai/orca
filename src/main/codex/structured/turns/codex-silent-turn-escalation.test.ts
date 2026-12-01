import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { CodexPromptRegistry } from '../prompts/codex-prompt-registry'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { readKeptThread } from '../threads/codex-kept-snapshot'
import {
  CODEX_SILENT_TURN_BUDGET_MS,
  CODEX_SILENT_TURN_CONFIRM_MS,
  CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS,
  createCodexSilentTurnWatch
} from './codex-silent-turn-watch'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'

const THREAD_ID = 'thread-1'
const TURN_ID = 'turn-1'

describe('Codex silent-turn escalation edge invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('does not call noteStateChanged on unconfirmed streaming deltas, only on safety-state changes', async () => {
    const noteStateChanged = vi.fn()
    const quarantine = vi.fn()
    const activeTurnIds = new Set<string>([TURN_ID])
    const session = {
      threadId: THREAD_ID,
      fence: 1,
      acquisitionGeneration: 'gen-1',
      ended: false,
      activeTurnIds,
      abortedTurnIds: new Set<string>(),
      dispatchEchoes: createCodexDispatchEchoes(),
      turnOpenWaits: createCodexTurnOpenWaits(),
      prompts: new CodexPromptRegistry(),
      backgroundTasks: new CodexBackgroundTaskTracker(THREAD_ID, new CodexSubagentExecutions()),
      connection: {
        closed: false,
        request: vi.fn(
          (_method: string, _params?: unknown, options?: { timeoutMs?: number }) =>
            new Promise((_resolve, reject) => {
              setTimeout(() => reject(new Error('timeout')), options?.timeoutMs ?? 10_000)
            })
        ),
        sharedRecovery: {
          quarantine,
          clearQuarantine: vi.fn(),
          setProtectedWorkload: vi.fn(),
          noteStateChanged
        }
      }
    } as unknown as CodexSession
    const watch = createCodexSilentTurnWatch({
      sessionId: 'sess-1',
      session: () => session,
      isCurrent: () => true
    })
    watch.observeNotification(THREAD_ID, 'turn/started', {
      threadId: THREAD_ID,
      turn: { id: TURN_ID }
    })
    await vi.advanceTimersByTimeAsync(
      CODEX_SILENT_TURN_BUDGET_MS +
        CODEX_SILENT_TURN_INTERRUPT_TIMEOUT_MS +
        CODEX_SILENT_TURN_CONFIRM_MS
    )
    expect(quarantine).toHaveBeenCalledTimes(1)
    noteStateChanged.mockClear()

    for (let i = 0; i < 100; i += 1) {
      watch.observeNotification(THREAD_ID, 'item/agentMessage/delta', {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        delta: `chunk-${i}`
      })
    }
    expect(noteStateChanged).not.toHaveBeenCalled()

    watch.observeNotification(THREAD_ID, 'item/started', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { id: 'tool-1', type: 'mcpToolCall', status: 'inProgress' }
    })
    expect(noteStateChanged).toHaveBeenCalledTimes(1)
    watch.observeNotification(THREAD_ID, 'item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { id: 'tool-1', type: 'mcpToolCall', status: 'completed' }
    })
    expect(noteStateChanged).toHaveBeenCalledTimes(2)
    watch.dispose()
  })

  it('excludes historical imported helpers from protected work while keeping unknown live children protected', () => {
    const subagents = new CodexSubagentExecutions()
    const tracker = new CodexBackgroundTaskTracker(THREAD_ID, subagents)
    subagents.register('hist-child', 'completed helper', undefined, undefined, { historical: true })
    expect(subagents.label('hist-child')).toBe('completed helper')
    expect(tracker.hasProtectedWork()).toBe(false)

    subagents.register('live-unknown', 'active helper', THREAD_ID)
    expect(tracker.hasProtectedWork()).toBe(true)
  })

  it('marks retried primary kept-thread errors as retried so a recovered snapshot stays proven', async () => {
    let attempts = 0
    const errors: { threadId: string; retried?: boolean }[] = []
    const read = readKeptThread({
      connection: {
        request: async () => {
          attempts += 1
          if (attempts === 1) {
            throw new Error('transient timeout')
          }
          return { data: [{ id: 'turn-ok', status: 'completed', items: [] }] }
        }
      },
      translator: { seedKeptTurns: () => {} },
      threadId: THREAD_ID,
      primary: true,
      timeoutMs: 5_000,
      onError: (threadId, _error, options) => {
        errors.push({ threadId, ...(options?.retried ? { retried: true } : {}) })
      }
    })
    await vi.advanceTimersByTimeAsync(1_000)
    const result = await read
    expect(result.turn?.turnId).toBe('turn-ok')
    expect(errors).toEqual([{ threadId: THREAD_ID, retried: true }])
  })
})
