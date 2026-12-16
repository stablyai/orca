import { describe, expect, it } from 'vitest'
import type { AgentJournalApprovalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { WorkerApprovalPayload } from '../../../../../shared/orchestration/approvals/worker-approval-payload'
import { claudeApprovalItem } from '../../../../claude/structured/journal/claude-structured-prompt-items'
import { codexApprovalItem } from '../../../../codex/structured/prompts/codex-structured-prompt-items'
import {
  CODEX_MCP_ELICITATION_METHOD,
  CodexPromptRegistry
} from '../../../../codex/structured/prompts/codex-prompt-registry'
import {
  applyCodexPromptAnswer,
  prepareCodexPromptAnswer
} from '../../../../codex/structured/prompts/codex-structured-prompt-replies'
import { describeCoordinatorAnswer } from '../turn-stops/worker-approval-text'
import { answerChatWorkerApproval } from './chat-worker-approval-prompt'
import {
  workerApprovalActions,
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

describe('worker approval relay options', () => {
  it('exposes allowForSession when the worker card offers acceptForSession', () => {
    const item = codexApprovalItemWithPersist(['session'])
    expect(workerApprovalActions(item.options)).toEqual(['allow', 'allowForSession', 'deny'])
    expect(openPayload(item).allowedActions).toEqual(['allow', 'allowForSession', 'deny'])
    expect(workerApprovalOption(item.options, 'allowForSession')?.id).toBe('acceptForSession')
  })

  it('keeps allow/deny only when the worker card offers no session option', () => {
    const item = codexApprovalItemWithPersist()
    expect(workerApprovalActions(item.options)).toEqual(['allow', 'deny'])
    expect(openPayload(item).allowedActions).toEqual(['allow', 'deny'])
    expect(workerApprovalOption(item.options, 'allowForSession')).toBeNull()
  })

  it('does not expose a standing allow_always option as allowForSession', () => {
    const item: AgentJournalApprovalItem = {
      kind: 'approval',
      title: 'Run a command?',
      detail: null,
      options: [
        { id: 'allow', label: 'Allow', intent: 'allow_once' },
        { id: 'always', label: 'Always allow', intent: 'allow_always' },
        { id: 'deny', label: 'Deny', intent: 'reject_once' }
      ],
      resolution: { ...PENDING }
    }
    expect(workerApprovalActions(item.options)).toEqual(['allow', 'deny'])
    expect(workerApprovalOption(item.options, 'allowForSession')).toBeNull()
  })

  it('omits allowForSession for a non-plan Claude prompt with no suggestions, and exposes it when suggestions exist', () => {
    const basePrompt = {
      requestId: 'req-1',
      promptKey: 'bash-1',
      toolUseId: 'tu-1',
      toolName: 'Bash',
      kind: 'approval' as const,
      displayName: 'Bash',
      input: { command: 'ls' },
      questionIds: [],
      settle: () => undefined
    }
    const withoutSuggestions = claudeApprovalItem({ ...basePrompt, suggestions: [] })
    expect(workerApprovalActions(withoutSuggestions.options)).toEqual(['allow', 'deny'])
    expect(openPayload(withoutSuggestions).allowedActions).toEqual(['allow', 'deny'])
    expect(workerApprovalOption(withoutSuggestions.options, 'allowForSession')).toBeNull()

    const withSuggestions = claudeApprovalItem({
      ...basePrompt,
      suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'localSettings' }]
    })
    expect(workerApprovalActions(withSuggestions.options)).toEqual([
      'allow',
      'allowForSession',
      'deny'
    ])
    expect(openPayload(withSuggestions).allowedActions).toEqual([
      'allow',
      'allowForSession',
      'deny'
    ])
    expect(workerApprovalOption(withSuggestions.options, 'allowForSession')?.id).toBe(
      'allowForSession'
    )
  })

  it('keeps both allow actions out when cross-line redaction touched the prompt', () => {
    const item: AgentJournalApprovalItem = {
      ...codexApprovalItemWithPersist(['session']),
      detail: 'dcap_abcdefghijklmnopqrstuv\nwxyz'
    }
    const payload = openPayload(item)
    expect(payload.allowedActions).toEqual(['deny'])
    expect(payload.personOnly).toBe(true)
  })

  it('reads a settled acceptForSession back as allowForSession', () => {
    const item: AgentJournalApprovalItem = {
      ...codexApprovalItemWithPersist(['session']),
      resolution: {
        state: 'resolved',
        selectedOptionId: 'acceptForSession',
        resolvedBy: 'trusted-local:orchestration:approval:person:ctx_1',
        resolvedAt: 1
      }
    }
    expect(workerApprovalDecisionOf(item)).toBe('allowForSession')
  })
})

describe('answering allowForSession for a Codex chat worker', () => {
  it('resolves acceptForSession to a session-persisted Codex reply', () => {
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
  })

  it('still refuses an agent allowForSession for a person-only prompt', async () => {
    const body: AgentJournalApprovalItem = {
      ...codexApprovalItemWithPersist(['session']),
      personOnly: true
    }
    const result = await answerChatWorkerApproval({
      sessionId: 'session_1',
      approvalId: 'item_1',
      dispatchId: 'ctx_1',
      decision: 'allowForSession',
      byAgent: true,
      readPrompt: async () => ({ revision: 1, body })
    })
    expect(result).toMatchObject({ ok: false, code: 'approval_requires_person' })
  })
})

describe('coordinator approval wording', () => {
  it('offers the session-scoped approve command inside its code span only when the card offers it', () => {
    const withSession = openPayload(codexApprovalItemWithPersist(['session']))
    const lines = describeCoordinatorAnswer(withSession, { dispatchId: 'ctx_1' })
    expect(lines.join('\n')).toContain('Allow for this session')
    expect(lines).toContain(
      "`orchestration approve --dispatch ctx_1 --prompt item_1 --reason '<reason>' --for-session` (allow for this session)"
    )
    const withoutSession = openPayload(codexApprovalItemWithPersist())
    expect(
      describeCoordinatorAnswer(withoutSession, { dispatchId: 'ctx_1' }).join('\n')
    ).not.toContain('--for-session')
  })
})
