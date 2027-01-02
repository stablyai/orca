// What a bot's own tools need on a new computer. Their list comes along in the bot's home, and what Orca keeps
// for them is handed over after the move; a program is only where it was installed.
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { BotToolServerSchema } from '#shared/bot-tools'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { COMPOSIO_HEADER_SOURCE } from '#shared/composio/composio-apps'
import type { BotMoveTools } from '#shared/rpc-contract/bot-move-step'
import { discoverBotToolAuth } from '../tool-oauth/bot-tool-oauth-discovery'
import { readBotToolCredentialsReader } from '../tools/bot-tool-credentials-async'
import { botToolsPath } from '../tools/bot-tools-path'

const ToolsFile = lazyZodSchema(() => z.object({ servers: z.array(BotToolServerSchema) }))
async function readServers(folder: string) {
  try {
    return ToolsFile.parse(JSON.parse(await readFile(botToolsPath(folder), 'utf8'))).servers
  } catch (error) {
    if (isFileMissing(error)) {
      return []
    }
    throw error
  }
}

/** The question waits for it. */
const ASKS_MS = 3_000

export async function botMoveTools(
  folder: string,
  signal: AbortSignal
): Promise<Omit<BotMoveTools, 'off'>> {
  const servers = await readServers(folder)
  const saved = await readBotToolCredentialsReader(folder, servers)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(ASKS_MS)])
  let composio = false
  let unchecked = false
  /** 'again': only a person can sign in there. */
  const needOf = async (server: (typeof servers)[number]): Promise<'again' | 'saved' | null> => {
    if (!('url' in server)) {
      return null
    }
    if (!server.credential) {
      // Claude and Codex keep their own sign-ins to a tool, so only the tool can say that it wants one.
      const need = await discoverBotToolAuth(server.url, { signal: deadline }).catch(() => null)
      unchecked ||= !need || need.kind === 'unavailable'
      return need?.kind === 'oauth' ? 'again' : null
    }
    const key = saved.credential(server.credential)
    if (key?.source === COMPOSIO_HEADER_SOURCE) {
      composio = true
      return null
    }
    return key || saved.oauth(server.credential)?.record.tokens ? 'saved' : null
  }
  const needs = await Promise.all(servers.map(needOf))
  const named = (need: 'again' | 'saved') =>
    servers.filter((_, at) => needs[at] === need).map(({ name }) => name)
  return {
    tools: named('again'),
    saved: named('saved'),
    programs: [...new Set(servers.flatMap((server) => ('url' in server ? [] : [server.command])))],
    composio,
    unchecked
  }
}
