// `orca bot group …`: create and edit bot group rooms over `bots.groups.*`.
import { BotNameSchema } from '../../shared/bot-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { getPresentNonBlankRepeatedStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { type BotsListResult, type HostBot, callBots, findBot } from './bot'

type GroupListResult = { groups: BotGroup[] }
type GroupResult = { group: BotGroup }

function parseGroupName(value: string): string {
  const parsed = BotNameSchema.safeParse(value)
  if (!parsed.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      parsed.error.issues[0]?.message ?? 'Invalid bot group name'
    )
  }
  return parsed.data
}

function memberIds(group: BotGroup): string[] {
  return group.members.map((member) => member.botId)
}

async function findGroup(client: HandlerContext['client'], selector: string): Promise<BotGroup> {
  const { result } = await callBots<GroupListResult>(client, 'bots.groups.list')
  const key = selector.toLowerCase()
  const byId = result.groups.find((entry) => entry.id === selector)
  const byName = result.groups.filter((entry) => entry.name.toLowerCase() === key)
  if (!byId && byName.length > 1) {
    const ids = byName.map((entry) => entry.id).join(', ')
    throw new RuntimeClientError(
      'invalid_argument',
      `More than one bot group named ${selector}; use an id: ${ids}`
    )
  }
  const group = byId ?? byName[0]
  if (!group) {
    throw new RuntimeClientError('invalid_argument', `No bot group named ${selector}`)
  }
  return group
}

async function resolveBots(
  client: HandlerContext['client'],
  selectors: readonly string[]
): Promise<HostBot[]> {
  const bots: HostBot[] = []
  for (const selector of selectors) {
    bots.push(await findBot(client, selector))
  }
  return bots
}

function memberSelectors(flags: HandlerContext['flags']): string[] {
  const selectors = getPresentNonBlankRepeatedStringFlag(flags, 'bot')
  if (selectors.length === 0) {
    throw new RuntimeClientError('invalid_argument', 'Pass at least one --bot.')
  }
  return selectors
}

export const BOT_GROUP_HANDLERS: Record<string, CommandHandler> = {
  'bot group list': async ({ client, json }) => {
    const response = await callBots<GroupListResult>(client, 'bots.groups.list')
    let names = new Map<string, string>()
    if (!json) {
      const { result } = await callBots<BotsListResult>(client, 'bots.list')
      names = new Map(result.bots.map((bot) => [bot.id, bot.name]))
    }
    printResult(response, json, ({ groups }) => {
      if (groups.length === 0) {
        return 'No bot groups.'
      }
      return groups
        .map((group) => {
          const remote = (group.remoteMembers ?? []).map(
            (member) => `${member.name} @ ${member.computer}`
          )
          const members = [...memberIds(group).map((id) => names.get(id) ?? id), ...remote].join(
            ', '
          )
          return `${group.name}  id: ${group.id}  members: ${members || '(none)'}`
        })
        .join('\n')
    })
  },
  'bot group create': async ({ flags, client, json }) => {
    const name = parseGroupName(getRequiredStringFlag(flags, 'name'))
    const bots = await resolveBots(client, memberSelectors(flags))
    const response = await callBots<GroupResult>(client, 'bots.groups.create', {
      name,
      botIds: bots.map((bot) => bot.id)
    })
    printResult(response, json, ({ group }) => {
      const members = bots.map((bot) => bot.name).join(', ')
      return `Created bot group ${JSON.stringify(group.name)} with ${members} (id: ${group.id}).`
    })
  },
  'bot group add': async ({ flags, client, json }) => {
    const group = await findGroup(client, getRequiredStringFlag(flags, 'group'))
    const bots = await resolveBots(client, memberSelectors(flags))
    const existing = memberIds(group)
    const additions = bots.filter((bot) => !existing.includes(bot.id))
    if (additions.length === 0) {
      throw new RuntimeClientError('invalid_argument', 'Those bots are already in the group.')
    }
    const response = await callBots<GroupResult>(client, 'bots.groups.update', {
      groupId: group.id,
      revision: group.revision,
      botIds: [...existing, ...additions.map((bot) => bot.id)]
    })
    printResult(response, json, ({ group: saved }) => {
      return `Added ${additions.map((bot) => bot.name).join(', ')} to bot group ${JSON.stringify(saved.name)}.`
    })
  },
  'bot group remove': async ({ flags, client, json }) => {
    const group = await findGroup(client, getRequiredStringFlag(flags, 'group'))
    const bots = await resolveBots(client, memberSelectors(flags))
    const existing = memberIds(group)
    const leaving = bots.filter((bot) => existing.includes(bot.id))
    if (leaving.length !== bots.length) {
      const names = bots
        .filter((bot) => !existing.includes(bot.id))
        .map((bot) => bot.name)
        .join(', ')
      throw new RuntimeClientError(
        'invalid_argument',
        `Not a member of ${JSON.stringify(group.name)}: ${names}`
      )
    }
    const leavingIds = new Set(leaving.map((bot) => bot.id))
    const remaining = existing.filter((id) => !leavingIds.has(id))
    if (remaining.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'A bot group needs at least one member; delete the group instead.'
      )
    }
    const response = await callBots<GroupResult>(client, 'bots.groups.update', {
      groupId: group.id,
      revision: group.revision,
      botIds: remaining
    })
    printResult(response, json, ({ group: saved }) => {
      return `Removed ${leaving.map((bot) => bot.name).join(', ')} from bot group ${JSON.stringify(saved.name)}.`
    })
  },
  'bot group rename': async ({ flags, client, json }) => {
    const group = await findGroup(client, getRequiredStringFlag(flags, 'group'))
    const name = parseGroupName(getRequiredStringFlag(flags, 'name'))
    const response = await callBots<GroupResult>(client, 'bots.groups.update', {
      groupId: group.id,
      revision: group.revision,
      name
    })
    printResult(response, json, ({ group: saved }) => {
      return `Renamed bot group ${JSON.stringify(group.name)} to ${JSON.stringify(saved.name)}.`
    })
  },
  'bot group delete': async ({ flags, client, json }) => {
    const group = await findGroup(client, getRequiredStringFlag(flags, 'group'))
    const response = await callBots<{ deleted: boolean }>(client, 'bots.groups.delete', {
      groupId: group.id
    })
    printResult(response, json, () => `Deleted bot group ${JSON.stringify(group.name)}.`)
  }
}
