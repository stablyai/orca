import { readFile } from 'node:fs/promises'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { botToolsPath } from '../tools/bot-tools-path'

const ToolNames = lazyZodSchema(() =>
  z.object({ servers: z.array(z.object({ name: z.string() })) })
)

/** The bot's own tools by name, without their saved sign-ins; none when the file can't be read. */
export async function readBotMoveToolNames(home: string): Promise<string[]> {
  try {
    const { servers } = ToolNames.parse(JSON.parse(await readFile(botToolsPath(home), 'utf8')))
    return servers.map(({ name }) => name)
  } catch {
    return []
  }
}
