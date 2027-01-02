import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpDialect } from './acp-dialect'
import { observedChildUpdate } from './observed-child-sessions'

export const PERPLEXITY_CHILD_UPDATE_METHOD = 'perplexity/session/child_update'

const SHELL_TITLE = /^(?:Running|Ran) ([\s\S]+)$/u

// A shell call names its command only in its title: `Running <command>`, then `Ran <command>`.
function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const command =
    update.name === 'bash' && update.rawInput === undefined
      ? SHELL_TITLE.exec(update.title ?? '')?.[1]
      : undefined
  return command === undefined ? update : { ...update, rawInput: { command } }
}

export const PERPLEXITY_ACP_DIALECT: AcpDialect = {
  normalizeToolUpdate,
  notification: (method, params) =>
    method === PERPLEXITY_CHILD_UPDATE_METHOD ? observedChildUpdate(params) : undefined,
  toolName: (update) => (typeof update.name === 'string' ? update.name : undefined)
}
