// The MCP tools for bot info, over the same RPCs as `orca bot`: the host decides who may call them.
import { z } from 'zod'
import type { McpTool } from '../../main/mcp-servers/agent-files/mcp-tool-server'
import type { Bot } from '#shared/bot-types'
import { BotNameSchema } from '#shared/bots/core/bot-record-schemas'
import { normalizeBotFolderMirror } from '#shared/bots/folders/bot-folder-mirror'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { callerChat } from '../automations/automation-caller-chat'
import { callBots } from '../bots/bot'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'

type Client = HandlerContext['client']

const ListBots = z.strictObject({})
const RenameBot = z.strictObject({
  bot: z.string().describe("The bot's id, or its name when only one bot has it."),
  name: z.string().describe('The new display name, up to 64 characters.')
})

function invalid(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

function parseArgs<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args)
  if (parsed.success) {
    return parsed.data
  }
  return invalid(
    parsed.error.issues.map(({ path, message }) => [...path, message].join(': ')).join('; ')
  )
}

const inputSchema = (schema: z.ZodType): object => z.toJSONSchema(schema, { io: 'input' })

async function listBots(client: Client) {
  const [roster, listing] = await Promise.all([
    // Only the roster has each bot's purpose; only the listing has pictures and folders.
    callBots(client, 'bots.roster', { ...callerChat(), withoutChats: true }),
    callBots(client, 'bots.list')
  ])
  const records = new Map(listing.result.bots.map((bot) => [bot.id, bot]))
  const folderOf = new Map(
    normalizeBotFolderMirror(listing.result.botSidebarFolders).folders.flatMap((folder) =>
      folder.keys.map((key) => [key, folder.name] as const)
    )
  )
  return {
    bots: roster.result.bots.map(({ id, name, agent, specialty, self }) => ({
      id,
      name,
      purpose: specialty,
      agent,
      picture: records.get(id)?.avatar ?? null,
      folder: folderOf.get(`${LOCAL_EXECUTION_HOST_ID}/${id}`) ?? null,
      ...(self ? { self } : {})
    }))
  }
}

/** Refuses a name two bots share, unlike the CLI's findBot: a rename must not pick one for the agent. */
function oneBot(bots: readonly Bot[], selector: string): Bot {
  const key = selector.trim().toLowerCase()
  if (!key) {
    invalid('Missing bot: pass its id or name.')
  }
  const byId = bots.find((bot) => bot.id === selector.trim())
  if (byId) {
    return byId
  }
  const named = bots.filter((bot) => bot.name.toLowerCase() === key)
  if (named.length > 1) {
    const ids = named.map((bot) => bot.id).join(', ')
    invalid(`${named.length} bots are named ${JSON.stringify(selector)}. Pass one id: ${ids}`)
  }
  return named[0] ?? invalid(`No bot has the id or name ${JSON.stringify(selector)}.`)
}

async function renameBot(client: Client, args: unknown) {
  const given = parseArgs(RenameBot, args)
  const name = parseArgs(BotNameSchema, given.name)
  const bot = oneBot((await callBots(client, 'bots.list')).result.bots, given.bot)
  try {
    const { result } = await callBots(client, 'bots.update', { botId: bot.id, updates: { name } })
    return { id: result.bot.id, name: result.bot.name, previousName: bot.name }
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'bot_name_taken') {
      invalid(`Another bot is already named ${JSON.stringify(name)}. Choose a different name.`)
    }
    if (error instanceof RuntimeClientError && error.code === 'bot_not_found') {
      invalid(`${bot.name} no longer exists.`)
    }
    throw error
  }
}

export function botMcpTools(client: Client): McpTool[] {
  return [
    {
      name: 'list_bots',
      title: 'List bots',
      description:
        "List the bots on this Orca host: id, name, purpose, agent, picture and sidebar folder. self, when present, marks the calling chat's own bot.",
      inputSchema: inputSchema(ListBots),
      annotations: { readOnlyHint: true, openWorldHint: false },
      call: async (args) => {
        parseArgs(ListBots, args)
        return await listBots(client)
      }
    },
    {
      name: 'rename_bot',
      title: 'Rename a bot',
      description:
        "Change a bot's display name. Its id, home folder and chats stay the same. Refuses a name another bot already has.",
      inputSchema: inputSchema(RenameBot),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false
      },
      call: (args) => renameBot(client, args)
    }
  ]
}
