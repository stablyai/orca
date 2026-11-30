import type { StructuredAgentSessionFirstMessage } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { BotRunFields } from './bot-chat-contract'

/** A message to a bot's session, as native chat sends it. */
export function botMessageBody(
  text: string,
  { memorySource, triggeredBy, automationRun, images = [] }: BotRunFields = {}
): StructuredAgentSessionFirstMessage['body'] {
  const imageBlocks = images.map(({ path }) => ({ type: 'image-ref' as const, path }))
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }, ...imageBlocks],
    ...(memorySource ? { memorySource } : {}),
    ...(memorySource && triggeredBy ? { triggeredBy } : {}),
    ...(automationRun ? { origin: 'automation-run' as const, automationRun } : {})
  }
}
