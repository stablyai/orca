import type { BotGroup } from '../../shared/bots/bot-group'
import type {
  BotGroupMemberModelInfo,
  BotGroupModelsResult,
  BotGroupSetModelResult
} from '../../shared/bots/bot-group-model-types'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getOptionalStringFlag, getPresentStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

function formatSource(source: BotGroupMemberModelInfo['source']): string {
  switch (source) {
    case 'group':
      return 'group override'
    case 'bot':
      return 'bot default'
    case 'default':
      return 'inherited default'
    case 'agent-default':
      return 'agent default'
  }
}

function formatMemberLine(member: BotGroupMemberModelInfo): string {
  const model = member.effectiveModel ?? '(agent default)'
  return `${member.botName} (${member.agent}): ${model} [${formatSource(member.source)}]`
}

async function findGroup(client: HandlerContext['client'], selector: string): Promise<BotGroup> {
  const { result } = await client.call<{ groups: BotGroup[] }>('bots.groups.list')
  const exact = result.groups.find((group) => group.id === selector)
  if (exact) {
    return exact
  }
  const key = selector.toLowerCase()
  const matches = result.groups.filter((group) => group.name.toLowerCase() === key)
  if (matches.length === 1) {
    return matches[0]
  }
  if (matches.length > 1) {
    const ids = matches.map((group) => group.id).join(', ')
    throw new RuntimeClientError(
      'invalid_argument',
      `Multiple groups named ${JSON.stringify(selector)}. Pass a group id instead: ${ids}`
    )
  }
  throw new RuntimeClientError('invalid_argument', `No group named ${selector}`)
}

function resolveMember(
  members: readonly BotGroupMemberModelInfo[],
  selector: string,
  groupName: string
): BotGroupMemberModelInfo {
  const exact = members.find((member) => member.botId === selector)
  if (exact) {
    return exact
  }
  const key = selector.toLowerCase()
  const matches = members.filter((member) => member.botName.toLowerCase() === key)
  if (matches.length === 1) {
    return matches[0]
  }
  if (matches.length > 1) {
    const ids = matches.map((member) => member.botId).join(', ')
    throw new RuntimeClientError(
      'invalid_argument',
      `Multiple bots named ${JSON.stringify(selector)} in ${groupName}. Pass a bot id instead: ${ids}`
    )
  }
  throw new RuntimeClientError('invalid_argument', `No bot named ${selector} in group ${groupName}`)
}

export const GROUP_HANDLERS: Record<string, CommandHandler> = {
  'group model': async ({ flags, client, json }) => {
    const groupSelector = getOptionalStringFlag(flags, 'group')
    if (!groupSelector) {
      throw new RuntimeClientError('invalid_argument', 'Missing <group> name or id')
    }
    const botSelector = getPresentStringFlag(flags, 'bot')
    const model = getPresentStringFlag(flags, 'model')
    const reset = flags.has('reset')
    const all = flags.has('all')
    const threadId = getPresentStringFlag(flags, 'thread')
    if (model && reset) {
      throw new RuntimeClientError('invalid_argument', 'Use either --model or --reset, not both')
    }
    if (botSelector && all) {
      throw new RuntimeClientError('invalid_argument', 'Use either --bot or --all, not both')
    }
    const group = await findGroup(client, groupSelector)
    const listed = await client.call<BotGroupModelsResult>('bots.groups.models', {
      groupId: group.id,
      ...(threadId ? { threadId } : {})
    })
    if (!model && !reset) {
      const members = botSelector
        ? [resolveMember(listed.result.members, botSelector, group.name)]
        : listed.result.members
      printResult({ ...listed, result: { ...listed.result, members } }, json, (value) =>
        value.members.length === 0
          ? `No local bots in ${value.groupName}.`
          : value.members.map(formatMemberLine).join('\n')
      )
      return
    }
    const targets = all
      ? listed.result.members
      : botSelector
        ? [resolveMember(listed.result.members, botSelector, group.name)]
        : listed.result.members.length === 1
          ? listed.result.members
          : null
    if (!targets) {
      const names = listed.result.members.map((member) => member.botName).join(', ')
      throw new RuntimeClientError(
        'invalid_argument',
        `Pass --bot <name|id> or --all to change models in ${group.name} (members: ${names || 'none'}).`
      )
    }
    if (targets.length === 0) {
      throw new RuntimeClientError('invalid_argument', `No local bots in ${group.name}.`)
    }
    const updates: {
      botId: string
      botName: string
      agent: BotGroupMemberModelInfo['agent']
      sessionId: string
      overrideModel: string | null
      effectiveModel: string | null
      source: BotGroupMemberModelInfo['source']
    }[] = []
    let lastEnvelope = listed
    for (const target of targets) {
      const response = await client.call<BotGroupSetModelResult>('bots.groups.setModel', {
        groupId: group.id,
        ...(threadId ? { threadId } : {}),
        botId: target.botId,
        model: reset ? null : (model ?? null)
      })
      lastEnvelope = { ...response, result: listed.result }
      updates.push({
        botId: target.botId,
        botName: target.botName,
        agent: target.agent,
        sessionId: target.sessionId,
        overrideModel: response.result.member.model ?? null,
        effectiveModel: response.result.effectiveModel,
        source: response.result.source
      })
    }
    printResult(
      {
        ...lastEnvelope,
        result: {
          groupId: group.id,
          groupName: group.name,
          threadId: threadId ?? null,
          updated: updates
        }
      },
      json,
      (value) =>
        value.updated
          .map((item) =>
            reset
              ? `Reset ${item.botName} in ${value.groupName} to ${item.effectiveModel ?? 'agent default'} [${formatSource(item.source)}].`
              : `Set ${item.botName} in ${value.groupName} to ${item.effectiveModel ?? '(agent default)'}.`
          )
          .join('\n')
    )
  }
}
