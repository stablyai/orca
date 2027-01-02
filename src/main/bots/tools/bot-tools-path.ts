// Where a bot's tools file lives, and the address it gives one credential, read without the editor's
// checks so the relay can compare it with the sealed one.
import { readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

/** In the bot's home. */
export const BOT_TOOLS_FILE = posix.join('.orca', 'bot-tools.json')
export const botToolsPath = (folder: string): string => join(folder, BOT_TOOLS_FILE)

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
