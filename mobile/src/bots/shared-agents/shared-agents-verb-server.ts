// The shell's answer to a page's shared-agents verb, for the computer the page or its bridge belongs to.
import { sharedAgentsParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-shared-agents-verb'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneSharedAgents } from './phone-shared-agents'

export async function serveSharedAgentsVerb(
  agents: Pick<
    PhoneSharedAgents,
    'ready' | 'find' | 'sendAgain' | 'answerRequest' | 'syncComputer'
  >,
  pairedHostId: string,
  raw: unknown,
  client: RpcClient | null = null
): Promise<{ sent: boolean }> {
  const params = sharedAgentsParamsSchema.parse(raw)
  await agents.ready()
  switch (params.action) {
    case 'sendAgain': {
      const agent = agents.find(pairedHostId, params.environmentId)
      return { sent: agent ? await agents.sendAgain(agent, params.clientMessageId) : false }
    }
    case 'answer':
      return { sent: await agents.answerRequest(pairedHostId, params.shareId, params.accept) }
    case 'follow':
      if (client !== null) {
        await agents.syncComputer(pairedHostId, client)
      }
      return { sent: client !== null }
  }
}
