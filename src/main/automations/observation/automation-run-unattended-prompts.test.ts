import { describe, expect, it } from 'vitest'
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption,
  AgentJournalQuestionItem,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { automationRunApprovalCallerKey } from '../../../shared/orchestration/approvals/worker-approval-payload'
import {
  settleUnattendedRunPrompts,
  UNATTENDED_AUTOMATION_DENY_FEEDBACK,
  type UnattendedRunPromptHost
} from './automation-run-unattended-prompts'

const SESSION_ID = 'session-1'
const RUN_ID = 'run-99'
const TURN_ID = 'turn-1'
const CALLER_KEY = automationRunApprovalCallerKey(RUN_ID)

const ALLOW_AND_DENY: AgentJournalPromptOption[] = [
  { id: 'allow-once', label: 'Allow', intent: 'allow_once' },
  { id: 'reject-once', label: 'Deny', intent: 'reject_once' }
]

function makeApprovalItem(
  itemId: string,
  revision: number,
  overrides: Partial<AgentJournalApprovalItem> = {},
  turnItemId = TURN_ID
): AgentJournalRenderItem {
  const body: AgentJournalApprovalItem = {
    kind: 'approval',
    title: 'Run shell command',
    toolName: 'Bash',
    detail: 'rm -rf /tmp/test',
    options: ALLOW_AND_DENY,
    resolution: {
      state: 'pending',
      selectedOptionId: null,
      resolvedBy: null,
      resolvedAt: null
    },
    ...overrides
  }
  return {
    itemId,
    revision,
    sequence: 1,
    observedAt: 1_000,
    turnScope: { kind: 'turn', turnItemId },
    body
  }
}

function makeQuestionItem(itemId: string, question: string): AgentJournalRenderItem {
  const body: AgentJournalQuestionItem = {
    kind: 'question',
    question,
    options: [{ id: 'opt-1', label: 'Option 1' }],
    resolution: {
      state: 'pending',
      selectedOptionId: null,
      resolvedBy: null,
      resolvedAt: null
    }
  }
  return {
    itemId,
    revision: 2,
    sequence: 2,
    observedAt: 1_000,
    turnScope: { kind: 'turn', turnItemId: TURN_ID },
    body
  }
}

type PromptCall = {
  callerKey: string | undefined
  itemId: string
  expectedRevision: number
  optionId: string | undefined
  feedback: string | undefined
}

function makeHost(
  prompts: readonly AgentJournalRenderItem[],
  options: {
    currentPrompts?: () => readonly AgentJournalRenderItem[]
    reread?: (itemId: string) => AgentJournalRenderItem | null
    respond?: (call: PromptCall) =>
      | {
          ok: true
          resolvedBy: string
        }
      | {
          ok: false
          message: string
        }
  } = {}
): { host: UnattendedRunPromptHost; calls: PromptCall[] } {
  const calls: PromptCall[] = []
  const host: UnattendedRunPromptHost = {
    deps: { store: { getConversation: () => ({ currentFence: 7 }) } },
    currentWork: async () => ({
      actionablePrompts: () => (options.currentPrompts ? options.currentPrompts() : prompts)
    }),
    approvalPrompt: async (_sessionId, itemId) =>
      options.reread ? options.reread(itemId) : (prompts.find((p) => p.itemId === itemId) ?? null),
    respondToPrompt: async (caller, request) => {
      const call: PromptCall = {
        callerKey: caller.callerKey,
        itemId: request.itemId,
        expectedRevision: request.expectedRevision,
        optionId: request.optionId,
        feedback: request.feedback
      }
      calls.push(call)
      const outcome = options.respond
        ? options.respond(call)
        : { ok: true as const, resolvedBy: caller.callerKey ?? '' }
      if (!outcome.ok) {
        return {
          ok: false,
          refusal: {
            code: 'agent_session_operation_invalid',
            retryable: false,
            message: outcome.message,
            details: { reason: 'promptGone' }
          }
        }
      }
      return {
        ok: true,
        replayed: false,
        fence: 7,
        cursor: { epoch: 'e1', sequence: 1 },
        value: {
          itemId: request.itemId,
          revision: request.expectedRevision + 1,
          resolution: {
            state: 'resolved',
            selectedOptionId: request.optionId ?? null,
            resolvedBy: outcome.resolvedBy,
            resolvedAt: 2_000
          }
        }
      }
    }
  }
  return { host, calls }
}

describe('settleUnattendedRunPrompts', () => {
  it('refuses a single-reject_once tool permission at its read revision, sending words only when declineFeedback is set', async () => {
    const withWords = makeApprovalItem('approval-claude', 5, { declineFeedback: true })
    const withoutWords = makeApprovalItem('approval-acp', 9)
    const otherTurn = makeApprovalItem(
      'approval-other-turn',
      3,
      { declineFeedback: true },
      'turn-2'
    )
    const { host, calls } = makeHost([withWords, withoutWords, otherTurn])

    const result = await settleUnattendedRunPrompts(host, SESSION_ID, RUN_ID, TURN_ID)

    expect(result).toEqual({ blocked: null })
    expect(calls).toEqual([
      {
        callerKey: CALLER_KEY,
        itemId: 'approval-claude',
        expectedRevision: 5,
        optionId: 'reject-once',
        feedback: UNATTENDED_AUTOMATION_DENY_FEEDBACK
      },
      {
        callerKey: CALLER_KEY,
        itemId: 'approval-acp',
        expectedRevision: 9,
        optionId: 'reject-once',
        feedback: undefined
      }
    ])
  })

  it('returns blocked for a question, a plan approval, and approvals with zero or multiple reject_once options', async () => {
    const question = makeQuestionItem('q-1', 'Which branch should I deploy?')
    const plan = makeApprovalItem('plan-1', 4, {
      title: 'Approve plan',
      subject: { kind: 'plan', text: '1. Do work' }
    })
    const noRefuse = makeApprovalItem('no-refuse', 4, {
      options: [{ id: 'allow-once', label: 'Allow', intent: 'allow_once' }]
    })
    const twoRefuses = makeApprovalItem('two-refuses', 4, {
      options: [
        { id: 'deny-a', label: 'Deny A', intent: 'reject_once' },
        { id: 'deny-b', label: 'Deny B', intent: 'reject_once' }
      ]
    })

    for (const [item, expectedKind] of [
      [question, 'question'],
      [plan, 'plan'],
      [noRefuse, 'permission'],
      [twoRefuses, 'permission']
    ] as const) {
      const { host, calls } = makeHost([item])
      const result = await settleUnattendedRunPrompts(host, SESSION_ID, RUN_ID, TURN_ID)
      expect(result.blocked?.kind).toBe(expectedKind)
      expect(result.blocked?.prompt.itemId).toBe(item.itemId)
      expect(calls).toEqual([])
    }
  })

  it('treats an item answered by a person meanwhile as a no-op', async () => {
    const prompt = makeApprovalItem('approval-raced', 6, { declineFeedback: true })
    const personAnswered = makeApprovalItem('approval-raced', 7, {
      declineFeedback: true,
      resolution: {
        state: 'resolved',
        selectedOptionId: 'allow-once',
        resolvedBy: 'local:ui',
        resolvedAt: 1_500
      }
    })
    const { host, calls } = makeHost([prompt], {
      respond: () => ({ ok: false, message: 'Revision mismatch' }),
      reread: () => personAnswered
    })

    const result = await settleUnattendedRunPrompts(host, SESSION_ID, RUN_ID, TURN_ID)

    expect(result).toEqual({ blocked: null })
    expect(calls).toHaveLength(1)
  })

  it('does not report blocked when the owning agent ended while refusing, even if the journal row stays pending', async () => {
    const prompt = makeApprovalItem('approval-ended', 6)
    let activePrompts: readonly AgentJournalRenderItem[] = [prompt]
    const { host } = makeHost([prompt], {
      currentPrompts: () => activePrompts,
      respond: () => {
        activePrompts = []
        return { ok: false, message: 'Item approval-ended was raised by an agent that has ended.' }
      },
      reread: () => prompt
    })

    const result = await settleUnattendedRunPrompts(host, SESSION_ID, RUN_ID, TURN_ID)

    expect(result).toEqual({ blocked: null })
  })

  it('returns blocked instead of throwing when respondToPrompt rejects and the prompt stays pending', async () => {
    const prompt = makeApprovalItem('approval-throw', 6)
    const { host } = makeHost([prompt], {
      respond: () => {
        throw new Error('provider transport disconnected')
      },
      reread: () => prompt
    })

    const result = await settleUnattendedRunPrompts(host, SESSION_ID, RUN_ID, TURN_ID)

    expect(result.blocked?.kind).toBe('permission')
    expect(result.blocked?.prompt.itemId).toBe('approval-throw')
  })

  it('re-checks later prompts after an await so a concurrently answered question does not fail the run', async () => {
    const approval = makeApprovalItem('approval-first', 3)
    const question = makeQuestionItem('q-second', 'Continue?')
    let activePrompts: readonly AgentJournalRenderItem[] = [approval, question]
    const { host } = makeHost([approval, question], {
      currentPrompts: () => activePrompts,
      respond: () => {
        activePrompts = []
        return { ok: true, resolvedBy: CALLER_KEY }
      }
    })

    const result = await settleUnattendedRunPrompts(host, SESSION_ID, RUN_ID, TURN_ID)

    expect(result).toEqual({ blocked: null })
  })
})
