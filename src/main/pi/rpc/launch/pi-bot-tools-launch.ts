import {
  PI_BOT_TOOLS_EXTENSION_FILE,
  PI_BOT_TOOLS_EXTENSION_SOURCE,
  piBotToolsConfig,
  piBotToolsHandoffPath,
  piBotToolsKey,
  removePiBotToolsHandoff,
  writePiBotToolsHandoff
} from '../../../bots/tools/bot-tools-pi'
import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import { writePiExtensionFile } from './pi-extension-file'
import type { PiRpcLaunchOptions } from './rpc-launch'

/**
 * A Pi launch's bot tools: the extension that registers them and where the handoff it reads them
 * from goes. The start writes the handoff once it owns the launch (`writeHandoff`), and `release`
 * removes it once the start is over, whether or not a Pi took it. None without servers.
 */
export async function piBotToolsLaunch(
  dataDirectory: string,
  tools: SessionMcpTools
): Promise<{
  botTools?: PiRpcLaunchOptions['botTools']
  writeHandoff?: () => Promise<void>
  release?: () => Promise<void>
}> {
  const config = piBotToolsConfig(tools)
  if (!config) {
    return {}
  }
  const extension = await writePiExtensionFile(
    dataDirectory,
    PI_BOT_TOOLS_EXTENSION_FILE,
    PI_BOT_TOOLS_EXTENSION_SOURCE
  )
  const handoff = piBotToolsHandoffPath(dataDirectory)
  return {
    botTools: { extension, handoff, servers: piBotToolsKey(tools) },
    writeHandoff: () => writePiBotToolsHandoff(handoff, config, tools.botId ?? ''),
    release: () => removePiBotToolsHandoff(handoff)
  }
}
