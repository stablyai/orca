import {
  cloudChatProvider,
  type CloudChatAgent
} from '../../../../../shared/agent-launch/cloud/cloud-chat-agent'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { CloudWorkerBlock } from './cloud-worker-admission'

/** Not the files and folders named after them. */
const VENDOR_NAMES: Record<CloudChatAgent, RegExp> = {
  'claude-cloud': /(?<![./])claude(?!\.md|\/)|anthropic/i,
  'codex-cloud': /(?<![./])codex(?!\/)|openai|chatgpt/i
}
const CLOUD_WORD = /cloud|nube|nuvem|nuage|облак|bulut|雲|云|クラウド|클라우드/i

/** Typed by the person at an Orca window or phone: not by an agent's CLI, another account or Orca. */
function typedByPerson(message: AgentJournalMessageItem): boolean {
  const { typedBy } = message
  return (
    message.role === 'user' &&
    !message.from &&
    !message.origin &&
    (typedBy?.by === 'host' || (typedBy?.by === 'device' && typedBy.own !== false))
  )
}

/** An agent stays with its own vendor's cloud until the person names another one in the chat. The
 *  words can't tell a request from a refusal, so this only backs up the agent's own reading. */
export async function otherVendorBlock(
  sessionId: string,
  ownAgent: string,
  agent: CloudChatAgent
): Promise<CloudWorkerBlock | null> {
  const { localAgent, label } = cloudChatProvider(agent)
  if (localAgent === ownAgent) {
    return null
  }
  const reads = await getStructuredAgentSessionHost()?.journalReads(sessionId)
  let named = false
  await reads?.visitItems({ kinds: ['message'] }, (_id, _sequence, body) => {
    if (named || body.kind !== 'message' || !typedByPerson(body)) {
      return
    }
    const text = body.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
    named = VENDOR_NAMES[agent].test(text) && CLOUD_WORD.test(text)
  })
  return named
    ? null
    : {
        code: 'cloud_worker_other_vendor',
        message: `The person hasn't asked for ${label} in this chat, and starting it sends the task to another company. Leave out --agent to use your own provider's cloud, or ask the person first.`
      }
}
