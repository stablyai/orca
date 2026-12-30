import { randomUUID } from 'node:crypto'
import { defineMethod } from '../../core'
import type { AgentQuestion } from '#shared/orca-profiles/persisted-ui-state-types'
import {
  AgentQuestionAddParams,
  AgentQuestionsClearParams
} from '#shared/rpc-contract/agent-questions/agent-questions-params'

// Kept in the host's UI state: every window hydrates it from the UI broadcast, and it survives a restart.
export const AGENT_QUESTION_METHODS = [
  defineMethod({
    name: 'agentQuestions.add',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentQuestionAddParams,
    handler: (params, { runtime }) => {
      const { records, agents, host } = runtime.parts
      const paneKey = records.getLiveTerminalPaneKey(params.terminal)
      if (!paneKey) {
        throw new Error('terminal_gone')
      }
      const store = host.requireStore()
      const question: AgentQuestion = {
        id: randomUUID(),
        at: Date.now(),
        paneKey,
        worktreeId: records.getTerminalWorktreeIdForHandle(params.terminal),
        agentType: agents.readPaneAgentIdentity(paneKey)?.status.agentType ?? undefined,
        ask: params.ask
      }
      store.updateUI?.({ agentQuestions: [...(store.getUI?.().agentQuestions ?? []), question] })
      return { id: question.id }
    }
  }),
  defineMethod({
    name: 'agentQuestions.clear',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentQuestionsClearParams,
    handler: (params, { runtime }) => {
      const store = runtime.parts.host.requireStore()
      const ids = new Set(params.ids)
      const questions = store.getUI?.().agentQuestions ?? []
      store.updateUI?.({ agentQuestions: questions.filter((question) => !ids.has(question.id)) })
      return { cleared: true }
    }
  })
]
