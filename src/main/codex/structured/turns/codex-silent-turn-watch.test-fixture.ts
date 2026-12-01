import { vi } from 'vitest'
import { CodexBackgroundTaskTracker } from '../background-work/codex-background-task-tracker'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { CodexPromptRegistry } from '../prompts/codex-prompt-registry'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'

export function createFakeSession(overrides: Partial<CodexSession> = {}) {
  const requests: { method: string; params: Record<string, unknown> | undefined }[] = []
  let requestImpl: (
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number | null; onReply?: (result?: unknown) => void }
  ) => Promise<unknown> = async () => ({})
  const forceCloseUnexpected = vi.fn(async () => true)
  const subagentExecutions = new CodexSubagentExecutions()
  const backgroundTasks = new CodexBackgroundTaskTracker('thread-1', subagentExecutions)
  const prompts = new CodexPromptRegistry()
  const session: CodexSession = {
    threadId: 'thread-1',
    fence: 1,
    acquisitionGeneration: 'gen-1',
    ended: false,
    activeTurnIds: new Set<string>(),
    abortedTurnIds: new Set<string>(),
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: {
      pid: 123,
      closed: false,
      request: (method, params, options) => {
        requests.push({ method, params })
        return requestImpl(method, params, options)
      },
      notify: vi.fn(),
      respond: vi.fn(),
      respondWithError: vi.fn(),
      close: vi.fn(async () => true)
    },
    prompts,
    options: new Map(),
    reportedOptions: {},
    translator: null,
    backgroundTasks,
    forceCloseUnexpected,
    ...overrides
  }
  return {
    session,
    requests,
    prompts,
    subagentExecutions,
    backgroundTasks,
    forceCloseUnexpected,
    setRequestImpl: (impl: typeof requestImpl) => {
      requestImpl = impl
    }
  }
}
