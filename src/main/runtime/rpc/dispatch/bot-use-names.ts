// The bots a command names: itself, or by a chat, a workspace, an automation, a webhook, an item or a group.
import { botOfAddress, parseBotAddress } from '#shared/bot-roster'
import { botGroupRoomMembers, isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { isRecord } from '#shared/validation/record'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../orca-runtime'

/** Bot ids, null for what is surely no bot's, and undefined for what isn't known here. */
export type BotNames = (string | null | undefined)[]
type Lookup = (runtime: OrcaRuntimeService, name: string) => Promise<BotNames> | BotNames

const botsOf = (runtime: OrcaRuntimeService) => runtime.parts.bots.records.list()

/** Also by name, and as an address. */
const bot: Lookup = (runtime, name) => [
  name === 'owner' ? null : botOfAddress(botsOf(runtime), parseBotAddress(name) ?? name)?.id
]

const chat: Lookup = async (runtime, id) => {
  if (isBotGroupMemberSession(id)) {
    const { loadedBotGroupMemberBotId } =
      await import('../../../bots/groups/bot-group-runtime-registry')
    return [loadedBotGroupMemberBotId(runtime, id)]
  }
  const { getStructuredAgentSessionHost } =
    await import('../../../native-chat/agent-session-wire/host/structured-agent-session-registry')
  const known = getStructuredAgentSessionHost()?.deps.store.getConversation(id)
  return [
    known
      ? (botOfHomeWorkspace(botsOf(runtime), known.location.workspaceId)?.id ?? null)
      : undefined
  ]
}

/** A bot is at work in its own chat. Any other caller can work for a bot without saying so. */
const caller: Lookup = async (runtime, id) =>
  (await chat(runtime, id)).filter((found) => found !== null)

const token: Lookup = async (_runtime, value) => {
  const { botToolRelay } = await import('../../../bots/tool-relay/bot-tool-relay')
  return [botToolRelay.botOf(value) ?? undefined]
}

const workspace: Lookup = async (runtime, selector) => {
  const bots = botsOf(runtime)
  const bare = selector.startsWith('id:') ? selector.slice(3) : selector
  const folder = folderIdOfSelector(selector) ?? bare
  const home = bots.find(({ folderWorkspaceId }) => folderWorkspaceId === folder)
  if (home) {
    return [home.id]
  }
  const path = selector.startsWith('path:') ? selector.slice(5) : null
  if (path) {
    const { botOfPath } = await import('../../../bots/workspaces/bot-home')
    return [(await botOfPath(bots, path))?.id ?? null]
  }
  const { store } = runtime.parts.host
  const isOther =
    bare === FLOATING_TERMINAL_WORKTREE_ID ||
    bare.includes('::') ||
    store?.getFolderWorkspaces().some(({ id }) => id === folder)
  return [isOther ? null : undefined]
}

const automation: Lookup = (runtime, id) => {
  const found = runtime.parts.host
    .requireStore()
    .listAutomations()
    .find((each) => each.id === id)
  return [found && (found.bot?.botId ?? null)]
}

const webhook: Lookup = async (runtime, id) => {
  const { webhookAgentOf } = await import('../methods/bots/composio/composio-ingress')
  return [webhookAgentOf(runtime, id) ?? undefined]
}

const item: Lookup = async (runtime, ref) => {
  const items = await runtime.parts.bots.botItems.existingStore(false)
  const { findItem } = await import('../methods/bots/items/write-support')
  return [(items && (await findItem(items, ref)))?.ownerBotId]
}

const group: Lookup = async (runtime, id) => {
  const { loadedBotGroups } = await import('../../../bots/groups/bot-group-runtime-registry')
  const groups = loadedBotGroups(runtime)
  return groups
    ? botGroupRoomMembers(groups.store.get(id)).flatMap((members) =>
        members.map(({ botId }) => botId)
      )
    : [undefined]
}

const LOOKUPS = new Map<string, Lookup>([
  ...['bot', 'botId', 'botIds', 'forBot'].map((key): [string, Lookup] => [key, bot]),
  ...['sessionId', 'sessionIds', 'chat', 'chatId', 'chatIds'].map((key): [string, Lookup] => [
    key,
    chat
  ]),
  ...['worktree', 'worktreeId', 'workspaceId', 'folderWorkspaceId'].map((key): [string, Lookup] => [
    key,
    workspace
  ]),
  ['botToken', token],
  ['callerSessionId', caller],
  ['automationId', automation],
  ['hookId', webhook],
  ['item', item],
  ['items', item],
  ['groupId', group]
])

/** What `key` of a command says, for the few that say the same under another name. */
function lookupOf(method: string, key: string): Lookup | undefined {
  if (key === 'id' && method.startsWith('automation.')) {
    return automation
  }
  return key === 'to' && method === 'bots.items.reassign' ? bot : LOOKUPS.get(key)
}

/** Whether a command with these keys can name a bot. */
export const canNameBot = (method: string, keys: readonly string[]): boolean =>
  keys.some((key) => key !== 'callerSessionId' && lookupOf(method, key))

/** Commands that make a chat name it before it is there, beside the workspace it is made in. */
const MAKES_CHAT = /^(agent\.launch|agentSession\.(create|ensure))$/

/** Every bot that a command names, at any depth. */
export async function botsNamed(
  runtime: OrcaRuntimeService,
  method: string,
  params: unknown
): Promise<BotNames> {
  const found: BotNames = []
  const ids = new Set(botsOf(runtime).map(({ id }) => id))
  const walk = async (key: string, value: unknown): Promise<void> => {
    if (typeof value === 'string') {
      const lookup = lookupOf(method, key)
      // A key that isn't known here can still say which bot.
      const named = lookup ? await lookup(runtime, value) : ids.has(value) ? [value] : []
      const isNew = MAKES_CHAT.test(method) && key === 'sessionId'
      found.push(...(isNew ? named.filter((each) => each !== undefined) : named))
    } else if (Array.isArray(value)) {
      for (const each of value) {
        await walk(key, each)
      }
    } else if (isRecord(value)) {
      if (method === 'agent.launch' && key === 'target' && value.kind !== 'existing') {
        // In a workspace that it makes itself.
        found.push(null)
      }
      for (const [name, each] of Object.entries(value)) {
        await walk(name, each)
      }
    }
  }
  await walk('', params)
  return found
}
