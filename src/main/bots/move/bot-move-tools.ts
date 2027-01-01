// What a bot's own tools need on a new computer. Their list comes along in the bot's home; their sign-ins and
// saved keys are sealed to this computer, and a program is only where it was installed.
import { COMPOSIO_HEADER_SOURCE } from '#shared/composio/composio-apps'
import type { BotMoveTools } from '#shared/rpc-contract/bot-move-step'
import { discoverBotToolAuth } from '../tool-oauth/bot-tool-oauth-discovery'
import { readBotToolCredentialsReader } from '../tools/bot-tool-credentials-async'
import { readBotToolServers } from '../tools/bot-tools-file'

/** The question waits for it. */
const ASKS_MS = 3_000

export async function botMoveTools(folder: string, signal: AbortSignal): Promise<BotMoveTools> {
  const servers = await readBotToolServers(folder)
  const saved = await readBotToolCredentialsReader(folder, servers)
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(ASKS_MS)])
  let composio = false
  const signsIn = async (server: (typeof servers)[number]): Promise<boolean> => {
    if (!('url' in server)) {
      return false
    }
    if (!server.credential) {
      // Claude and Codex keep their own sign-ins to a tool, so only the tool can say that it wants one.
      const need = await discoverBotToolAuth(server.url, { signal: deadline }).catch(() => null)
      return need?.kind === 'oauth'
    }
    const key = saved.credential(server.credential)
    if (key?.source === COMPOSIO_HEADER_SOURCE) {
      composio = true
      return false
    }
    return key !== null || saved.oauth(server.credential)?.record.tokens !== undefined
  }
  const needs = await Promise.all(servers.map(signsIn))
  return {
    tools: servers.filter((_, at) => needs[at]).map(({ name }) => name),
    programs: [...new Set(servers.flatMap((server) => ('url' in server ? [] : [server.command])))],
    composio
  }
}
