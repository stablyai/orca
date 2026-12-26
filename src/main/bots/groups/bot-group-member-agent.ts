import { isBotAgent, type BotAgent } from '../../../shared/bot-types'
import type { BotGroup, BotGroupMember } from '../../../shared/bots/groups/bot-group'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botSessionAgent } from '../turns/bot-preamble'

export function groupMemberSessionAgent(
  member: Pick<BotGroupMember, 'sessionId' | 'agent'>,
  botAgent: BotAgent
): BotAgent {
  const live = getStructuredAgentSessionHost()?.deps.store.getConversation(
    member.sessionId
  )?.provider
  return botSessionAgent(member.agent ?? botAgent, live)
}

export function withGroupMemberAgents(group: BotGroup): BotGroup {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return group
  }
  const hydrate = (members: BotGroupMember[]): BotGroupMember[] => {
    let changed = false
    const next = members.map((member) => {
      const provider = store.getConversation(member.sessionId)?.provider
      if (provider !== undefined && isBotAgent(provider) && provider !== member.agent) {
        changed = true
        return { ...member, agent: provider }
      }
      return member
    })
    return changed ? next : members
  }
  const members = hydrate(group.members)
  let threadsChanged = false
  const threads = group.threads?.map((thread) => {
    const threadMembers = hydrate(thread.members)
    if (threadMembers !== thread.members) {
      threadsChanged = true
      return { ...thread, members: threadMembers }
    }
    return thread
  })
  if (members === group.members && !threadsChanged) {
    return group
  }
  return { ...group, members, ...(threads ? { threads } : {}) }
}
