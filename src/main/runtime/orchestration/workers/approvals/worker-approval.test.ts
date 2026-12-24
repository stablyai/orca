import { describe, expect, it } from 'vitest'
import type { AgentJournalApprovalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  closedApproval,
  workerApprovalOfferedDecisions,
  WorkerApprovalPayloadSchema,
  type WorkerApprovalPayload
} from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import { codexApprovalItem } from '../../../../codex/structured/prompts/codex-structured-prompt-items'
import {
  CODEX_COMMAND_APPROVAL_METHOD,
  CODEX_FILE_CHANGE_APPROVAL_METHOD,
  CODEX_MCP_ELICITATION_METHOD,
  CodexPromptRegistry
} from '../../../../codex/structured/prompts/codex-prompt-registry'
import {
  applyCodexPromptAnswer,
  prepareCodexPromptAnswer
} from '../../../../codex/structured/prompts/codex-structured-prompt-replies'
import { answerChatWorkerApproval } from './chat-worker-approval-prompt'
import {
  workerApprovalDecisionOf,
  workerApprovalOption,
  workerApprovalPayload
} from './worker-approval'

const WORKER = { handle: 'orca_session_id:worker', dispatchId: 'ctx_1', taskId: 'task_1' }
const PENDING = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
} as const

function codexApprovalItemWithPersist(
  persist?: string | readonly string[]
): AgentJournalApprovalItem {
  return codexApprovalItem({
    method: CODEX_MCP_ELICITATION_METHOD,
    params: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      message: 'Allow Computer Use to use "Kiro"?',
      mode: 'form',
      requestedSchema: { type: 'object', properties: {} },
      _meta: {
        codex_approval_kind: 'mcp_tool_call',
        ...(persist === undefined ? {} : { persist }),
        tool_params: { app: 'dev.kiro.desktop' }
      }
    },
    detail: null
  })
}

function openPayload(item: AgentJournalApprovalItem): WorkerApprovalPayload {
  return workerApprovalPayload({ approvalId: 'item_1', item, worker: WORKER })
}

describe('worker approval session relay', () => {
  it('relays Codex acceptForSession with v1-compatible payload and builds session-persisted reply', () => {
    const params = {
      threadId: 'thread-1',
      turnId: 'turn-1',
      message: 'Allow Computer Use to use "Kiro"?',
      mode: 'form',
      requestedSchema: { type: 'object', properties: {} },
      _meta: {
        codex_approval_kind: 'mcp_tool_call',
        persist: ['session'],
        tool_params: { app: 'dev.kiro.desktop' }
      }
    }
    const item = codexApprovalItem({ method: CODEX_MCP_ELICITATION_METHOD, params, detail: null })
    const payload = openPayload(item)

    // Wire payload keeps allowedActions to v1 allow/deny so older clients still parse the card.
    expect(payload.allowedActions).toEqual(['allow', 'deny'])
    expect(payload.allowForSession).toBe(true)
    expect(workerApprovalOfferedDecisions(payload)).toEqual(['allow', 'allowForSession', 'deny'])
    expect(WorkerApprovalPayloadSchema.safeParse(payload).success).toBe(true)

    const closed = closedApproval(payload, {
      by: 'person',
      decision: 'allow',
      forSession: true,
      reason: null,
      reasonDelivered: false
    })
    expect(closed.allowedActions).toEqual([])
    expect(closed.allowForSession).toBeUndefined()
    expect(closed.outcome?.decision).toBe('allow')
    expect(closed.outcome?.forSession).toBe(true)
    expect(WorkerApprovalPayloadSchema.safeParse(closed).success).toBe(true)

    const prompt = new CodexPromptRegistry().register({
      id: 101,
      method: CODEX_MCP_ELICITATION_METHOD,
      params
    })!
    const pick = (decision: 'allow' | 'allowForSession') => {
      const option = workerApprovalOption(item.options, decision)!
      return applyCodexPromptAnswer(
        prompt,
        prepareCodexPromptAnswer(prompt, { kind: 'option', optionId: option.id })
      )
    }
    expect(pick('allow')).toEqual({ action: 'accept', content: null, _meta: null })
    expect(pick('allowForSession')).toEqual({
      action: 'accept',
      content: null,
      _meta: { persist: 'session' }
    })

    const withoutPersist = openPayload(codexApprovalItemWithPersist())
    expect(withoutPersist.allowForSession).toBeUndefined()
    expect(workerApprovalOfferedDecisions(withoutPersist)).toEqual(['allow', 'deny'])
    expect(
      workerApprovalOption(codexApprovalItemWithPersist().options, 'allowForSession')
    ).toBeNull()
  })

  it('never exposes standing allow_always options, even with spoofed session option ids', () => {
    const item: AgentJournalApprovalItem = {
      kind: 'approval',
      title: 'Run a command?',
      detail: null,
      options: [
        { id: 'allow', label: 'Allow', intent: 'allow_once' },
        { id: 'allowForSession', label: 'Always allow', intent: 'allow_always' },
        { id: 'deny', label: 'Deny', intent: 'reject_once' }
      ],
      resolution: { ...PENDING }
    }
    expect(openPayload(item).allowForSession).toBeUndefined()
    expect(workerApprovalOption(item.options, 'allowForSession')).toBeNull()
  })

  it('marks Codex command acceptForSession as sessionOnly only when explicitly offered in availableDecisions', () => {
    const offered = codexApprovalItem({
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { command: 'ls', availableDecisions: ['accept', 'acceptForSession', 'decline'] },
      detail: null
    })
    expect(openPayload(offered).allowForSession).toBe(true)
    expect(workerApprovalOption(offered.options, 'allowForSession')?.id).toBe('acceptForSession')

    // Legacy Codex builds omit availableDecisions and may predate AcceptForSession.
    const fallback = codexApprovalItem({
      method: CODEX_COMMAND_APPROVAL_METHOD,
      params: { command: 'ls' },
      detail: null
    })
    expect(openPayload(fallback).allowForSession).toBeUndefined()
    expect(workerApprovalOption(fallback.options, 'allowForSession')).toBeNull()

    // File-change approvals with grantRoot put the granted directory in description, which relay omits.
    const withGrantRoot = codexApprovalItem({
      method: CODEX_FILE_CHANGE_APPROVAL_METHOD,
      params: {
        grantRoot: '/repo',
        availableDecisions: ['accept', 'acceptForSession', 'decline']
      },
      detail: 'edit README.md'
    })
    expect(openPayload(withGrantRoot).allowForSession).toBeUndefined()
    expect(workerApprovalOption(withGrantRoot.options, 'allowForSession')).toBeNull()
  })

  it('omits allowForSession when no v1 allow/deny action exists', () => {
    const sessionOnlyItem: AgentJournalApprovalItem = {
      kind: 'approval',
      title: 'Run a command?',
      detail: null,
      options: [
        {
          id: 'acceptForSession',
          label: 'Allow for this session',
          intent: 'allow_always',
          sessionOnly: true
        },
        { id: 'cancel', label: 'Stop' }
      ],
      resolution: { ...PENDING }
    }
    const payload = openPayload(sessionOnlyItem)
    expect(payload.allowedActions).toEqual([])
    expect(payload.allowForSession).toBeUndefined()
  })

  it('enforces cross-line redaction and person-only boundaries on allowForSession', async () => {
    const redacted: AgentJournalApprovalItem = {
      ...codexApprovalItemWithPersist(['session']),
      detail: 'dcap_abcdefghijklmnopqrstuv\nwxyz'
    }
    const payload = openPayload(redacted)
    expect(payload.allowedActions).toEqual(['deny'])
    expect(payload.allowForSession).toBeUndefined()
    expect(payload.personOnly).toBe(true)
    expect(workerApprovalOfferedDecisions(payload)).toEqual(['deny'])

    // Even when a prompt is not personOnly, an agent cannot grant session-wide approval.
    const ordinary = codexApprovalItemWithPersist(['session'])
    const result = await answerChatWorkerApproval({
      sessionId: 'session_1',
      approvalId: 'item_1',
      dispatchId: 'ctx_1',
      decision: 'allowForSession',
      byAgent: true,
      readPrompt: async () => ({ revision: 1, body: ordinary })
    })
    expect(result).toMatchObject({ ok: false, code: 'approval_requires_person' })
  })

  it('reads a settled session-only option back as allow with forSession', () => {
    const item: AgentJournalApprovalItem = {
      ...codexApprovalItemWithPersist(['session']),
      resolution: {
        state: 'resolved',
        selectedOptionId: 'acceptForSession',
        resolvedBy: 'trusted-local:orchestration:approval:person:ctx_1',
        resolvedAt: 1
      }
    }
    expect(workerApprovalDecisionOf(item)).toEqual({ decision: 'allow', forSession: true })
  })
})
