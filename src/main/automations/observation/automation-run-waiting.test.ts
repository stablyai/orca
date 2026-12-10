import { describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { formatAutomationRuns } from '../../../cli/automations/automation-format'
import { WORKER_MODEL_WAIT_MS } from '../../runtime/orchestration/workers/turn-stops/worker-model-wait-report'
import {
  attachAutomationRunsWaiting,
  deriveAutomationRunWaiting,
  type AutomationRunWaitingChatHost
} from './automation-run-waiting'

const BASE_TIME = Date.parse('2026-12-10T22:00:00.000Z')

function makeRun(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'auto-1',
    title: 'Nightly check',
    scheduledFor: BASE_TIME,
    status: 'dispatched',
    trigger: 'manual',
    workspaceId: 'ws-1',
    sessionKind: 'chat',
    chatSessionId: 'chat-1',
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: BASE_TIME,
    dispatchedAt: BASE_TIME,
    createdAt: BASE_TIME,
    ...overrides
  }
}

function approvalPrompt(observedAt: number, title = 'Allow Bash?'): AgentJournalRenderItem {
  return {
    itemId: 'prompt-approval',
    revision: 1,
    sequence: 10,
    observedAt,
    body: {
      kind: 'approval',
      title,
      toolName: 'Bash',
      detail: 'rm -rf /tmp/foo',
      options: [],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

function questionPrompt(
  observedAt: number,
  question = 'Which environment?'
): AgentJournalRenderItem {
  return {
    itemId: 'prompt-question',
    revision: 1,
    sequence: 11,
    observedAt,
    body: {
      kind: 'question',
      question,
      options: [],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
}

describe('automation-run-waiting', () => {
  it('derives permission waiting for a chat run parked on an approval prompt and formats CLI output', async () => {
    const promptAt = BASE_TIME + 30_000
    const host: AutomationRunWaitingChatHost = {
      currentWork: async () => ({
        actionablePrompts: () => [questionPrompt(promptAt - 5_000), approvalPrompt(promptAt)],
        working: () => true
      })
    }
    const [enriched] = await attachAutomationRunsWaiting([makeRun()], {
      getChatHost: () => host,
      now: () => promptAt + 1_000
    })

    expect(enriched.waiting).toEqual({
      on: 'permission',
      since: promptAt,
      what: 'Allow Bash?'
    })
    expect(formatAutomationRuns({ runs: [enriched as AutomationRun] })).toBe(
      `run-1  auto-1  dispatched  manual  2026-12-10T22:00:00.000Z\nNightly check\ndispatched, waiting on a permission prompt since 2026-12-10T22:00:30.000Z: Allow Bash?`
    )
  })

  it('derives quiet waiting only past the 10-minute threshold and skips runs with active background work', async () => {
    const lastChangeAt = BASE_TIME + 60_000
    let backgroundTasks: { id: string; kind: 'command'; state: 'working' | 'done' }[] = []
    const host: AutomationRunWaitingChatHost = {
      currentWork: async () => ({
        actionablePrompts: () => [],
        working: () => true
      }),
      journalReads: async () => ({
        lastActivityAt: async () => lastChangeAt
      }),
      readStatusSummary: () => ({
        updatedAt: lastChangeAt,
        backgroundTasks
      })
    }

    // Under 10 minutes: no waiting field.
    expect(
      await deriveAutomationRunWaiting(makeRun(), {
        getChatHost: () => host,
        now: () => lastChangeAt + WORKER_MODEL_WAIT_MS - 1
      })
    ).toBeUndefined()

    // Past 10 minutes with no active background work: quiet waiting + CLI line.
    const [quietRun] = await attachAutomationRunsWaiting([makeRun()], {
      getChatHost: () => host,
      now: () => lastChangeAt + WORKER_MODEL_WAIT_MS
    })
    expect(quietRun.waiting).toEqual({ on: 'quiet', since: lastChangeAt })
    expect(formatAutomationRuns({ runs: [quietRun as AutomationRun] })).toBe(
      `run-1  auto-1  dispatched  manual  2026-12-10T22:00:00.000Z\nNightly check\ndispatched, no output since 2026-12-10T22:01:00.000Z`
    )

    // Held open by an active background task: stays out of quiet notice.
    backgroundTasks = [{ id: 'bg-1', kind: 'command', state: 'working' }]
    expect(
      await deriveAutomationRunWaiting(makeRun(), {
        getChatHost: () => host,
        now: () => lastChangeAt + WORKER_MODEL_WAIT_MS + 60_000
      })
    ).toBeUndefined()
  })

  it('derives terminal run waiting from real agentWait shapes and skips final runs without I/O', async () => {
    const waitSince = BASE_TIME + 15_000
    const getTerminalInteractiveWait = vi.fn(async (handle: string) =>
      handle === 'term-hook'
        ? { source: 'hook' as const, since: waitSince }
        : handle === 'term-prompt'
          ? {
              source: 'prompt-text' as const,
              reason: 'agent-interactive-prompt' as const,
              since: waitSince
            }
          : null
    )
    const terminals = {
      getTerminalHandleForPaneKey: vi.fn((paneKey: string) =>
        paneKey === 'pane-hook' ? 'term-hook' : paneKey === 'pane-prompt' ? 'term-prompt' : null
      ),
      getTerminalInteractiveWait
    }

    const hookRun = makeRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'pane-hook'
    })
    expect(await deriveAutomationRunWaiting(hookRun, { terminals })).toEqual({
      on: 'permission',
      since: waitSince
    })

    const promptRun = makeRun({
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalPaneKey: 'pane-prompt'
    })
    expect(await deriveAutomationRunWaiting(promptRun, { terminals })).toEqual({
      on: 'question',
      since: waitSince,
      what: 'agent-interactive-prompt'
    })

    const completedRun = makeRun({ status: 'completed' })
    const getChatHost = vi.fn(() => null)
    const result = await attachAutomationRunsWaiting([completedRun], { getChatHost, terminals })
    expect(result[0]).toBe(completedRun)
    expect(getChatHost).not.toHaveBeenCalled()
  })
})
