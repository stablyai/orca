import { describe, expect, it } from 'vitest'
import type { AgentJournalApprovalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  workerApprovalOfferedDecisions,
  type WorkerApprovalPayload
} from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import { codexApprovalItem } from '../../../../codex/structured/prompts/codex-structured-prompt-items'
import {
  CODEX_COMMAND_APPROVAL_METHOD,
  CODEX_FILE_CHANGE_APPROVAL_METHOD,
  CODEX_MCP_ELICITATION_METHOD
} from '../../../../codex/structured/prompts/codex-prompt-registry'
import { answerChatWorkerApproval } from './chat-worker-approval-prompt'
import {
  chatApprovalRedactedAcrossLines,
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

  it('marks toolName cross-line capability redaction as person-only without allow actions', () => {
    const redactedTool: AgentJournalApprovalItem = {
      ...codexApprovalItemWithPersist(['session']),
      toolName: 'dcap_abcdefghijklmnopqrstuv\nwxyz'
    }
    expect(chatApprovalRedactedAcrossLines(redactedTool)).toBe(true)
    const payload = openPayload(redactedTool)
    expect(payload.allowedActions).toEqual(['deny'])
    expect(payload.allowForSession).toBeUndefined()
    expect(payload.personOnly).toBe(true)
    expect(workerApprovalOfferedDecisions(payload)).toEqual(['deny'])
  })
})
