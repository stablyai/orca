import type { z } from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import {
  homeShortcutParamsSchema,
  type homeShortcutResultSchema
} from '../../mobile-web-shell/bridge/native-capabilities/bridge-home-shortcut-verb'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { canPinBotShortcuts, pinBotShortcut } from './bot-home-shortcut'

/** Serves native.homeshortcut.act. */
export async function serveHomeShortcutVerb(
  client: RpcClient | null,
  pairedHostId: string,
  params: unknown
): Promise<z.infer<typeof homeShortcutResultSchema>> {
  const request = homeShortcutParamsSchema.parse(params)
  if (request.action === 'status') {
    return { supported: canPinBotShortcuts() }
  }
  if (!client) {
    throw new Error('no desktop connection to read the bot from')
  }
  const { botId, executionHost = LOCAL_EXECUTION_HOST_ID } = request
  return { requested: await pinBotShortcut(client, { pairedHostId, executionHost }, botId) }
}
