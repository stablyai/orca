import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { CodexPromptRegistry } from '../prompts/codex-prompt-registry'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { readKeptCodexSnapshot, readKeptThread } from '../threads/codex-kept-snapshot'
import { attachCodexSilentTurnWatch } from './codex-silent-turn-escalation'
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

  it('holds silence watch past 10 minutes on reattach for an active statusless sleep item and rearms on completion', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'thread/turns/list') {
        return {
          data: [
            {
              id: TURN_ID,
              status: 'inProgress',
              items: [
                {
                  type: 'sleep',
                  id: 'sleep-1h',
                  durationMs: 60 * 60 * 1_000,
                  startedAtMs: 1_700_000_000_000,
                  completedAtMs: null
                }
              ]
            }
          ]
        }
      }
      return {}
    })
    const snapshot = await readKeptCodexSnapshot({
      connection: { request },
      translator: {
        seedTurnOrdinals: () => {},
        seedRunningItems: () => [],
        seedKeptTurns: () => {}
      },
      threadId: THREAD_ID,
      ownServer: false,
      timeoutMs: 5_000,
      onError: () => {}
    })
    const session = {
      threadId: THREAD_ID,
      fence: 1,
      acquisitionGeneration: 'gen-sleep',
      ended: false,
      activeTurnIds: new Set<string>([TURN_ID]),
      abortedTurnIds: new Set<string>(),
      dispatchEchoes: createCodexDispatchEchoes(),
      turnOpenWaits: createCodexTurnOpenWaits(),
      prompts: new CodexPromptRegistry(),
      backgroundTasks: new CodexBackgroundTaskTracker(THREAD_ID, new CodexSubagentExecutions()),
      connection: { closed: false, request }
    } as unknown as CodexSession
    const sessions = new Map<string, CodexSession>([['sess-sleep', session]])
    attachCodexSilentTurnWatch({
      sessionId: 'sess-sleep',
      session,
      sessions,
      deps: {},
      keptTurns: snapshot.turns
    })
    request.mockClear()

    // Active statusless sleep must survive past the 10-minute silence budget without interrupt.
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS + 5 * 60_000)
    expect(request).not.toHaveBeenCalledWith('turn/interrupt', expect.anything(), expect.anything())

    // Authoritative completion releases the sleep hold and rearms the 10-minute budget.
    session.silentTurnWatch?.observeNotification(THREAD_ID, 'item/completed', {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      item: { type: 'sleep', id: 'sleep-1h', durationMs: 60 * 60 * 1_000 }
    })
    await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS - 1)
    expect(request).not.toHaveBeenCalledWith('turn/interrupt', expect.anything(), expect.anything())
    await vi.advanceTimersByTimeAsync(1)
    expect(request).toHaveBeenCalledWith(
      'turn/interrupt',
      { threadId: THREAD_ID, turnId: TURN_ID },
      expect.anything()
    )
    session.silentTurnWatch?.dispose()
  })

  it('does not hold silence watch on reattach for completed sleep items or non-running items', async () => {
    const cases: {
      name: string
      turnStatus: string
      items: Record<string, unknown>[]
      expectsInterrupt: boolean
    }[] = [
      {
        name: 'completedAtMs sleep and completed mcp tool',
        turnStatus: 'inProgress',
        items: [
          {
            type: 'sleep',
            id: 'sleep-done',
            durationMs: 60 * 60 * 1_000,
            startedAtMs: 1_700_000_000_000,
            completedAtMs: 1_700_000_005_000
          },
          { type: 'mcpToolCall', id: 'mcp-done', status: 'completed' },
          { type: 'agentMessage', id: 'msg-1', text: 'still thinking' }
        ],
        expectsInterrupt: true
      },
      {
        name: 'explicitly completed status sleep',
        turnStatus: 'inProgress',
        items: [
          { type: 'sleep', id: 'sleep-status', durationMs: 60 * 60 * 1_000, status: 'completed' }
        ],
        expectsInterrupt: true
      },
      {
        name: 'completed imageGeneration',
        turnStatus: 'inProgress',
        items: [{ type: 'imageGeneration', id: 'img-done', status: 'completed' }],
        expectsInterrupt: true
      },
      {
        name: 'sleep inside completed turn',
        turnStatus: 'completed',
        items: [{ type: 'sleep', id: 'sleep-ended-turn', durationMs: 60 * 60 * 1_000 }],
        expectsInterrupt: false
      }
    ]
    for (const tc of cases) {
      const request = vi.fn(async (method: string) => {
        if (method === 'thread/turns/list') {
          return { data: [{ id: TURN_ID, status: tc.turnStatus, items: tc.items }] }
        }
        return {}
      })
      const read = await readKeptThread({
        connection: { request },
        translator: { seedKeptTurns: () => {} },
        threadId: THREAD_ID,
        primary: true,
        timeoutMs: 5_000,
        onError: () => {}
      })
      const session = {
        threadId: THREAD_ID,
        fence: 1,
        acquisitionGeneration: `gen-${tc.name}`,
        ended: false,
        activeTurnIds: new Set<string>(tc.turnStatus === 'inProgress' ? [TURN_ID] : []),
        abortedTurnIds: new Set<string>(),
        dispatchEchoes: createCodexDispatchEchoes(),
        turnOpenWaits: createCodexTurnOpenWaits(),
        prompts: new CodexPromptRegistry(),
        backgroundTasks: new CodexBackgroundTaskTracker(THREAD_ID, new CodexSubagentExecutions()),
        connection: { closed: false, request }
      } as unknown as CodexSession
      const sessions = new Map<string, CodexSession>([[tc.name, session]])
      attachCodexSilentTurnWatch({
        sessionId: tc.name,
        session,
        sessions,
        deps: {},
        keptTurns: read.turn ? [read.turn] : []
      })
      request.mockClear()
      await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS)
      const interruptCalls = request.mock.calls.filter(([method]) => method === 'turn/interrupt')
      expect(interruptCalls, tc.name).toHaveLength(tc.expectsInterrupt ? 1 : 0)
      session.silentTurnWatch?.dispose()
    }
  })

  it('holds silence watch past 10 minutes on reattach for active imageGeneration statuses and rearms on completion', async () => {
    for (const status of ['in_progress', 'generating'] as const) {
      const request = vi.fn(async (method: string) => {
        if (method === 'thread/turns/list') {
          return {
            data: [
              {
                id: TURN_ID,
                status: 'inProgress',
                items: [{ type: 'imageGeneration', id: `img-${status}`, status }]
              }
            ]
          }
        }
        return {}
      })
      const snapshot = await readKeptCodexSnapshot({
        connection: { request },
        translator: {
          seedTurnOrdinals: () => {},
          seedRunningItems: () => [],
          seedKeptTurns: () => {}
        },
        threadId: THREAD_ID,
        ownServer: false,
        timeoutMs: 5_000,
        onError: () => {}
      })
      const session = {
        threadId: THREAD_ID,
        fence: 1,
        acquisitionGeneration: `gen-img-${status}`,
        ended: false,
        activeTurnIds: new Set<string>([TURN_ID]),
        abortedTurnIds: new Set<string>(),
        dispatchEchoes: createCodexDispatchEchoes(),
        turnOpenWaits: createCodexTurnOpenWaits(),
        prompts: new CodexPromptRegistry(),
        backgroundTasks: new CodexBackgroundTaskTracker(THREAD_ID, new CodexSubagentExecutions()),
        connection: { closed: false, request }
      } as unknown as CodexSession
      const sessions = new Map<string, CodexSession>([[`sess-img-${status}`, session]])
      attachCodexSilentTurnWatch({
        sessionId: `sess-img-${status}`,
        session,
        sessions,
        deps: {},
        keptTurns: snapshot.turns
      })
      request.mockClear()

      await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS + 5 * 60_000)
      expect(request, status).not.toHaveBeenCalledWith(
        'turn/interrupt',
        expect.anything(),
        expect.anything()
      )

      session.silentTurnWatch?.observeNotification(THREAD_ID, 'item/completed', {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        item: { type: 'imageGeneration', id: `img-${status}`, status: 'completed' }
      })
      await vi.advanceTimersByTimeAsync(CODEX_SILENT_TURN_BUDGET_MS - 1)
      expect(request, status).not.toHaveBeenCalledWith(
        'turn/interrupt',
        expect.anything(),
        expect.anything()
      )
      await vi.advanceTimersByTimeAsync(1)
      expect(request, status).toHaveBeenCalledWith(
        'turn/interrupt',
        { threadId: THREAD_ID, turnId: TURN_ID },
        expect.anything()
      )
      session.silentTurnWatch?.dispose()
    }
  })
})
