import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { OPENAI_SPEECH_KEY_MAX_LENGTH } from '../../shared/rpc-contract/speech/speech-params'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import { getRequiredStringFlag } from '../arguments/flags'
import type {
  ReadAloudServerSetResult,
  ReadAloudServerStatus
} from '../../shared/speech/read-aloud/read-aloud-params'

export function formatReadAloudServerStatus(
  status: ReadAloudServerStatus & { reachable?: boolean }
): string {
  if (!status.configured) {
    return 'No voice server on this host. Phones read replies aloud with their own voice, where they have one.'
  }
  if (status.unreadable === 'sealed-elsewhere') {
    return 'The voice server on this computer was saved by another Orca app here, which this one cannot read. Change it in that app, or run `orca speech read-aloud-server clear` first.'
  }
  if (status.unreadable) {
    return 'The saved voice server cannot be read. Run `orca speech read-aloud-server set` again.'
  }
  const key = status.hasApiKey
    ? status.protection === 'plaintext'
      ? ' (API key saved unencrypted: this host cannot seal secrets)'
      : ' (API key saved)'
    : ''
  const lines = [
    `Phones read replies aloud with ${status.model} / ${status.voice} at ${status.baseUrl}${key}.`
  ]
  if (status.reachable === false) {
    lines.push('It did not answer, so read aloud will fail until it does.')
  }
  return lines.join('\n')
}

async function callReadAloudServerMethod(
  client: Pick<HandlerContext['client'], 'call'>,
  method: string,
  params?: { baseUrl: string; model: string; voice: string; apiKey?: string }
): Promise<RuntimeRpcSuccess<ReadAloudServerStatus | ReadAloudServerSetResult>> {
  try {
    return params === undefined
      ? await client.call<ReadAloudServerStatus>(method)
      : await client.call<ReadAloudServerSetResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server cannot read replies aloud yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
}

export const SPEECH_READ_ALOUD_SERVER_HANDLERS: Record<string, CommandHandler> = {
  'speech read-aloud-server status': async ({ client, json }) => {
    printResult(
      await callReadAloudServerMethod(client, 'speech.readAloudServer.status'),
      json,
      formatReadAloudServerStatus
    )
  },
  'speech read-aloud-server set': async ({ client, flags, json }) => {
    const params = {
      baseUrl: getRequiredStringFlag(flags, 'base-url'),
      model: getRequiredStringFlag(flags, 'model'),
      voice: getRequiredStringFlag(flags, 'voice')
    }
    // The key only ever arrives on stdin, never as a flag.
    const apiKey =
      flags.get('key-stdin') === true
        ? await readApiKeyFromStdin({
            name: 'a speech provider key',
            pipeExample:
              'printf %s "$KEY" | orca speech read-aloud-server set --base-url … --model … --voice … --key-stdin',
            maxLength: OPENAI_SPEECH_KEY_MAX_LENGTH
          })
        : undefined
    const result = await callReadAloudServerMethod(
      client,
      'speech.readAloudServer.set',
      apiKey === undefined ? params : { ...params, apiKey }
    )
    printResult(result, json, formatReadAloudServerStatus)
  },
  'speech read-aloud-server clear': async ({ client, json }) => {
    printResult(
      await callReadAloudServerMethod(client, 'speech.readAloudServer.clear'),
      json,
      formatReadAloudServerStatus
    )
  }
}
