import type { Bot, BotAgent } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'

export type BotGroupHostRef = {
  kind: 'local' | 'environment' | 'pairing-code'
  environment?: string
  environmentId?: string
  machineName?: string
  runtimeId: string
}

export type BotGroupHostSummary = BotGroupHostRef & {
  status: 'ok'
  groupCount: number
}

export type BotGroupUnreachableHost = {
  kind: 'environment'
  environment: string
  environmentId: string
  status: 'unreachable' | 'unsupported'
  error: string
}

export type BotGroupReplyModeSummary =
  | { kind: 'all' }
  | { kind: 'mentions' }
  | { kind: 'bot'; botId: string; botName: string | null }

export type BotGroupMemberSummary = {
  botId: string
  name: string | null
  agent: BotAgent | null
  paused?: boolean
}

export type BotGroupRemoteMemberSummary = {
  environmentId: string
  computer: string
  botId: string
  name: string
  agent: BotAgent
}

export type BotGroupSummary = {
  id: string
  name: string
  host: BotGroupHostRef
  replyMode: BotGroupReplyModeSummary
  members: BotGroupMemberSummary[]
  remoteMembers: BotGroupRemoteMemberSummary[]
  threadCount: number
}

export type BotGroupListResult = {
  hosts: BotGroupHostSummary[]
  groups: BotGroupSummary[]
  unreachable: BotGroupUnreachableHost[]
}

export type BotGroupMemberLookup = Pick<Bot, 'id' | 'name' | 'agent' | 'paused'>

export function projectBotGroup(
  group: BotGroup,
  host: BotGroupHostRef,
  botsById: ReadonlyMap<string, BotGroupMemberLookup>
): BotGroupSummary {
  const replyMode: BotGroupReplyModeSummary =
    group.replyMode.kind === 'bot'
      ? {
          kind: 'bot',
          botId: group.replyMode.botId,
          botName: botsById.get(group.replyMode.botId)?.name ?? null
        }
      : { kind: group.replyMode.kind }

  const members: BotGroupMemberSummary[] = group.members.map((member) => {
    const bot = botsById.get(member.botId)
    if (!bot) {
      return { botId: member.botId, name: null, agent: null }
    }
    return {
      botId: member.botId,
      name: bot.name,
      agent: bot.agent,
      ...(bot.paused ? { paused: true } : {})
    }
  })

  const remoteMembers: BotGroupRemoteMemberSummary[] = (group.remoteMembers ?? []).map(
    (member) => ({
      environmentId: member.environmentId,
      computer: member.computer,
      botId: member.botId,
      name: member.name,
      agent: member.agent
    })
  )

  return {
    id: group.id,
    name: group.name,
    host: {
      kind: host.kind,
      ...(host.environment ? { environment: host.environment } : {}),
      ...(host.environmentId ? { environmentId: host.environmentId } : {}),
      ...(host.machineName ? { machineName: host.machineName } : {}),
      runtimeId: host.runtimeId
    },
    replyMode,
    members,
    remoteMembers,
    threadCount: group.threads?.length ?? 0
  }
}

export function formatBotGroupHostLabel(
  host: Pick<
    BotGroupHostRef,
    'kind' | 'environment' | 'environmentId' | 'machineName' | 'runtimeId'
  >
): string {
  if (host.kind === 'local') {
    return host.machineName ? `local (${host.machineName})` : 'local'
  }
  if (host.kind === 'environment') {
    const label = host.environment ?? host.environmentId ?? host.runtimeId
    return host.machineName && host.machineName !== label ? `${label} (${host.machineName})` : label
  }
  return host.machineName ? `pairing-code (${host.machineName})` : 'pairing-code'
}

function formatReplyMode(replyMode: BotGroupReplyModeSummary): string {
  if (replyMode.kind === 'bot') {
    return replyMode.botName
      ? `bot:${replyMode.botName} (${replyMode.botId})`
      : `bot:${replyMode.botId}`
  }
  return replyMode.kind
}

function formatLocalMember(member: BotGroupMemberSummary): string {
  if (!member.name) {
    return `bot:${member.botId}`
  }
  const details = [member.agent, member.paused ? 'paused' : null].filter(
    (part): part is string => part !== null
  )
  return details.length > 0 ? `${member.name} (${details.join(', ')})` : member.name
}

function formatRemoteMember(member: BotGroupRemoteMemberSummary): string {
  return `${member.name} (${member.agent}, on ${member.computer})`
}

function formatBotGroupEntry(group: BotGroupSummary): string {
  const lines = [
    `${group.name}  id: ${group.id}`,
    `  Host: ${formatBotGroupHostLabel(group.host)}`,
    `  Reply mode: ${formatReplyMode(group.replyMode)}`,
    `  Members: ${group.members.length > 0 ? group.members.map(formatLocalMember).join(', ') : 'none'}`
  ]
  if (group.remoteMembers.length > 0) {
    lines.push(`  Remote members: ${group.remoteMembers.map(formatRemoteMember).join(', ')}`)
  }
  lines.push(`  Threads: ${group.threadCount}`)
  return lines.join('\n')
}

export function formatBotGroupList(result: BotGroupListResult): string {
  if (result.groups.length === 0) {
    const singleHost = result.hosts.length === 1 ? result.hosts[0] : null
    return singleHost
      ? `No bot groups on ${formatBotGroupHostLabel(singleHost)}.`
      : 'No bot groups.'
  }
  return result.groups.map(formatBotGroupEntry).join('\n\n')
}
