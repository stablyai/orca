import {
  PI_BOT_TOOLS_EXTENSION_FILE,
  PI_BOT_TOOLS_EXTENSION_SOURCE,
  piBotToolsConfig,
  piBotToolsKey,
  removePiBotToolsHandoff,
  writePiBotToolsHandoff
} from '../../../bots/bot-tools-pi'
import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { writePiExtensionFile } from './pi-extension-file'
import type { PiRpcLaunchOptions } from './rpc-launch'

/**
 * A Pi launch's bot tools: the extension that registers them, the handoff file it reads them from,
 * and a release that removes the handoff once the start is over, whether or not a Pi took it. None
 * without servers.
 */
export async function piBotToolsLaunch(
  dataDirectory: string,
  tools: SessionMcpTools
): Promise<{ botTools?: PiRpcLaunchOptions['botTools']; release?: () => Promise<void> }> {
  const config = piBotToolsConfig(tools)
  if (!config) {
    return {}
  }
  const handoff = await writePiBotToolsHandoff(dataDirectory, config, tools.botId ?? '')
  const extension = await writePiExtensionFile(
    dataDirectory,
    PI_BOT_TOOLS_EXTENSION_FILE,
    PI_BOT_TOOLS_EXTENSION_SOURCE
  ).catch(async (error: unknown) => {
    await removePiBotToolsHandoff(handoff)
    throw error
  })
  return {
    botTools: { extension, handoff, servers: piBotToolsKey(tools) },
    release: () => removePiBotToolsHandoff(handoff)
  }
}
