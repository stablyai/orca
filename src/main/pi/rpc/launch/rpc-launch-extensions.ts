import {
  PI_BOT_TOOLS_EXTENSION_FILE,
  PI_BOT_TOOLS_EXTENSION_SOURCE
} from '../../../bots/bot-tools-pi'
import {
  PI_MEMORY_FLUSH_EXTENSION_FILE,
  PI_MEMORY_FLUSH_EXTENSION_SOURCE
} from '../../managed-extensions/memory-flush-extension-source'
import { writePiExtensionFile } from './pi-extension-file'
import type { PiRpcLaunchOptions } from './rpc-launch'

export async function piRpcLaunchExtensions(
  directory: string,
  botServers: string | null,
  memoryFlush?: boolean
): Promise<Pick<PiRpcLaunchOptions, 'botTools' | 'memoryFlushExtension'>> {
  return {
    ...(botServers
      ? {
          botTools: {
            extension: await writePiExtensionFile(
              directory,
              PI_BOT_TOOLS_EXTENSION_FILE,
              PI_BOT_TOOLS_EXTENSION_SOURCE
            ),
            servers: botServers
          }
        }
      : {}),
    ...(memoryFlush
      ? {
          memoryFlushExtension: await writePiExtensionFile(
            directory,
            PI_MEMORY_FLUSH_EXTENSION_FILE,
            PI_MEMORY_FLUSH_EXTENSION_SOURCE
          )
        }
      : {})
  }
}
