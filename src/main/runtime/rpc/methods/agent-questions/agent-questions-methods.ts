import { randomUUID } from 'node:crypto'
import { defineMethod, InvalidArgumentError } from '../../core'
import type { AgentQuestion } from '#shared/orca-profiles/persisted-ui-state-types'
import {
  AGENT_QUESTIONS_MAX,
  AgentQuestionAddParams,
  AgentQuestionsClearParams
} from '#shared/rpc-contract/agent-questions/agent-questions-params'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'

function requireUIStore(host: { requireStore: () => RuntimeStore }) {
  const store = host.requireStore()
  if (!store.getUI || !store.updateUI) {
    throw new Error('runtime_unavailable')
  }
  return { getUI: store.getUI.bind(store), updateUI: store.updateUI.bind(store) }
}

// This host's UI state: its windows hydrate it from the UI broadcast, and it survives a restart.
export const AGENT_QUESTION_METHODS = [
  defineMethod({
    name: 'agentQuestions.add',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentQuestionAddParams,
    handler: (params, context) => {
      // The handle is the only pane identity a CLI call carries, as with orchestration's --from.
      if (context.plugin || !isAgentRpcCaller(context.caller)) {
        throw new InvalidArgumentError('Only an agent in an Orca terminal can add a question.')
      }
      const { records, agents, host } = context.runtime.parts
      const paneKey = records.getLiveTerminalPaneKey(params.terminal)
      if (!paneKey) {
        throw new Error('terminal_gone')
      }
      const store = requireUIStore(host)
      const question: AgentQuestion = {
        id: randomUUID(),
        at: Date.now(),
        paneKey,
        worktreeId: records.getTerminalWorktreeIdForHandle(params.terminal),
        agentType: agents.readPaneAgentIdentity(paneKey)?.status.agentType ?? undefined,
        ask: params.ask
      }
      const questions = [...(store.getUI().agentQuestions ?? []), question]
      store.updateUI({ agentQuestions: questions.slice(-AGENT_QUESTIONS_MAX) })
      return { id: question.id }
    }
  }),
  defineMethod({
    name: 'agentQuestions.clear',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentQuestionsClearParams,
    handler: (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can clear questions.')
      }
      const store = requireUIStore(context.runtime.parts.host)
      const ids = new Set(params.ids)
      const questions = store.getUI().agentQuestions ?? []
      store.updateUI({ agentQuestions: questions.filter((question) => !ids.has(question.id)) })
      return { cleared: true }
    }
  })
]
