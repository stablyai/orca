// What Import from another app asks the bot's computer: the bots other apps keep there.
import { useEffect, useState } from 'react'
import * as z from 'zod'
import {
  BOT_IMPORT_APPS,
  type BotImportSource
} from '../../../../src/shared/bots/create/bot-import'
import { readAcrossReconnect } from '../../transport/rpc/read-across-reconnect'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

const candidate = z.looseObject({
  agent: z.string(),
  name: z.string(),
  path: z.string(),
  absolutePath: z.string(),
  importedAs: z.looseObject({ botId: z.string(), name: z.string() }).optional()
})

const botImportSourcesRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.import.sources',
    method: 'bots.import.sources',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'bot-import-sources',
      z
        .looseObject({
          sources: z.array(
            z.looseObject({ app: z.string(), home: z.string(), bots: z.array(candidate) })
          )
        })
        // A newer host's app this build can't name is left out.
        .transform(({ sources }) =>
          sources.filter((source): source is BotImportSource =>
            BOT_IMPORT_APPS.some((app) => app !== 'export' && app === source.app)
          )
        )
    )
  })
)

export type BotImportSourcesRead =
  | { status: 'loading' }
  | { status: 'ready'; sources: BotImportSource[] }
  | { status: 'failed' }

/** Reads the computer's other-app bots; a lost connection is retried once it is back. */
async function readBotImportSources(
  client: RpcClient,
  signal: AbortSignal
): Promise<BotImportSourcesRead> {
  try {
    // An older host's refusal resolves, then fails to interpret: both settle as failed.
    const response = await readAcrossReconnect(
      client,
      () => botImportSourcesRead.request(client),
      signal
    )
    return { status: 'ready', sources: botImportSourcesRead.interpret(response) }
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    return { status: 'failed' }
  }
}

/** The chosen computer's other-app bots, read once per computer, as the desktop reads them per host. */
export function useBotImportSources(client: RpcClient | null): BotImportSourcesRead {
  const [answer, setAnswer] = useState<{ client: RpcClient; read: BotImportSourcesRead } | null>(
    null
  )
  useEffect(() => {
    if (!client) {
      return
    }
    const reading = new AbortController()
    void readBotImportSources(client, reading.signal).then(
      (read) => {
        if (!reading.signal.aborted) {
          setAnswer({ client, read })
        }
      },
      () => undefined
    )
    return () => reading.abort()
  }, [client])
  return answer && answer.client === client ? answer.read : { status: 'loading' }
}
