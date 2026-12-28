import { defineMethod, notShared } from '../../core'
import { structuredCallerFor } from './creation/structured-agent-session-gate'
import {
  AgentPromptListPendingParams,
  AgentPromptRespondParams
} from '../../../../../shared/rpc-contract/agent-prompt-params'
import { AgentPromptService } from '../../../agent-prompt/agent-prompt-service'
import {
  agentPromptRuntime,
  createAgentPromptDirectory
} from '../../../agent-prompt/agent-prompt-sources'
import type { OrcaRuntimeService } from '../../../orca-runtime'

const services = new WeakMap<object, AgentPromptService>()

function serviceFor(runtime: OrcaRuntimeService): AgentPromptService {
  const existing = services.get(runtime)
  if (existing) {
    return existing
  }
  const created = new AgentPromptService(createAgentPromptDirectory(agentPromptRuntime(runtime)))
  services.set(runtime, created)
  return created
}

export const AGENT_PROMPT_METHODS = [
  defineMethod({
    name: 'agentPrompt.listPending',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentPromptListPendingParams,
    handler: (_params, ctx) => serviceFor(ctx.runtime).listPending()
  }),
  defineMethod({
    name: 'agentPrompt.respond',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentPromptRespondParams,
    handler: (params, ctx) =>
      serviceFor(ctx.runtime).respond({
        ...params,
        callerKey: structuredCallerFor(ctx).callerKey
      })
  })
]
