import { isCloudChatAgent } from '#shared/agent-launch/cloud/cloud-chat-agent'
import type { AgentSessionProviderHandoff } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import { buildStructuredAgentSessionProviderHandoffText } from './structured-agent-session-provider-handoff'

const LEFT_CLOUD_NOTE =
  "[The earlier agent worked in its vendor's cloud, on a copy of the GitHub repository. Files it changed there are not in this workspace unless someone pulled them. Check the files here before you rely on such a change.]"
const ENTERED_CLOUD_NOTE =
  "[The earlier agent worked on the user's computer. You work in the cloud, on a copy of the GitHub repository, which may lack changes that were not pushed.]"

/** The conversation an agent gets when it takes over a chat. When the chat moved into or out of the
 *  cloud, it also says that the earlier agent's edits did not come along. */
export async function buildHandoffText(
  journal: Pick<AgentSessionJournal, 'reads'>,
  clientMessageId: string,
  fence: number,
  handoff: Pick<AgentSessionProviderHandoff, 'fromProvider' | 'toProvider'> | undefined,
  carriedMessageIds?: readonly string[]
): Promise<string | null> {
  const text = await buildStructuredAgentSessionProviderHandoffText(
    journal,
    clientMessageId,
    fence,
    carriedMessageIds
  )
  if (
    !text ||
    !handoff ||
    isCloudChatAgent(handoff.fromProvider) === isCloudChatAgent(handoff.toProvider)
  ) {
    return text
  }
  const note = isCloudChatAgent(handoff.toProvider) ? ENTERED_CLOUD_NOTE : LEFT_CLOUD_NOTE
  return `${note}\n\n${text}`
}
