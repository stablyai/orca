// Where a bot's tools file lives, and the address it gives one credential, read without the editor's
// checks so the relay can compare it with the sealed one.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { BotFailureError } from '../../shared/bots/bot-failure-copy'

export const botToolsPath = (folder: string): string => join(folder, '.orca', 'bot-tools.json')

/** A tool's opaque id: its credential's, which outlives a rename; hashed, so a client never learns it. */
export const botOwnToolId = (credential: string): string =>
  createHash('sha256').update(credential).digest('base64url').slice(0, 22)

const ToolsFile = lazyZodSchema(() =>
  z.object({
    servers: z.array(z.unknown())
  })
)
const NamedTool = lazyZodSchema(() => z.object({ url: z.string(), credential: z.string() }))

/** The URL of the tool in `folder`'s tools file that names `credentialId`, or null when none does. */
export async function botToolUrlOf(folder: string, credentialId: string): Promise<string | null> {
  let file: unknown
  try {
    file = JSON.parse(await readFile(botToolsPath(folder), 'utf8'))
  } catch {
    return null
  }
  const parsed = ToolsFile.safeParse(file)
  for (const server of parsed.success ? parsed.data.servers : []) {
    const tool = NamedTool.safeParse(server)
    if (tool.success && tool.data.credential === credentialId) {
      return tool.data.url
    }
  }
  return null
}

const ToolEntry = lazyZodSchema(() =>
  z.object({ name: z.string(), url: z.string().optional(), credential: z.string().optional() })
)

/** Each tool's name, address and credential as the file has them; none without a file, throws on a bad one. */
export async function botToolEntriesOf(
  folder: string
): Promise<{ name: string; url?: string; credential?: string }[]> {
  let text: string
  try {
    text = await readFile(botToolsPath(folder), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  return z.array(ToolEntry).parse(ToolsFile.parse(JSON.parse(text)).servers)
}

/** Whether `server` is the tool a request means: by `id` when it gives one (which outlives a rename), else by `name`. */
export function isRequestedBotTool(
  server: { name: string; credential?: string },
  name: string,
  id?: string
): boolean {
  return id ? !!server.credential && botOwnToolId(server.credential) === id : server.name === name
}

/** The name of the tool `id` names, else `name`; throws when `id` names none. */
export async function botToolNameById(folder: string, name: string, id?: string): Promise<string> {
  if (!id) {
    return name
  }
  const named = (await botToolEntriesOf(folder)).find((entry) =>
    isRequestedBotTool(entry, name, id)
  )
  if (!named) {
    throw new BotFailureError('toolGone')
  }
  return named.name
}
