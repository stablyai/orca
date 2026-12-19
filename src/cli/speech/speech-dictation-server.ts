import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { OPENAI_SPEECH_KEY_MAX_LENGTH } from '../../shared/rpc-contract/speech/speech-params'
import type {
  DictationServerSetResult,
  DictationServerStatus
} from '../../shared/speech/dictation-server-params'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import { getRequiredStringFlag } from '../arguments/flags'

export function formatDictationServerStatus(
  status: DictationServerStatus & { reachable?: boolean; turnedDictationOn?: boolean }
): string {
  if (!status.configured) {
    return status.inUse
      ? 'Dictation on this host is set to use a dictation server, but none is saved. Run `orca speech dictation-server set`, or pick another model.'
      : 'No dictation server on this host.'
  }
  if (status.unreadable === 'sealed-elsewhere') {
    return 'The dictation server on this computer was saved by another Orca app here, which this one cannot read. Change it in that app, or run `orca speech dictation-server clear` first.'
  }
  if (status.unreadable) {
    return 'The saved dictation server cannot be read. Run `orca speech dictation-server set` again.'
  }
  const key = status.hasApiKey
    ? status.protection === 'plaintext'
      ? ' (API key saved unencrypted: this host cannot seal secrets)'
      : ' (API key saved)'
    : ''
  const server = `${status.model} at ${status.baseUrl}${key}`
  const lines = [
    status.inUse
      ? `Dictation on this host is set to use ${server}.`
      : `Dictation server saved: ${server}. Dictation on this host uses another model; run \`orca speech dictation-server set\` again to switch to it.`
  ]
  if (status.reachable === false) {
    lines.push('It did not answer, so dictation will fail until it does.')
  }
  if (status.turnedDictationOn) {
    lines.push('Voice dictation was off on this host; it is now on.')
  } else if (status.inUse && !status.dictationEnabled) {
    lines.push(
      'Voice dictation is turned off on this host. Run `orca speech dictation-server set` again to turn it on.'
    )
  }
  return lines.join('\n')
}

async function callDictationServerMethod(
  client: Pick<HandlerContext['client'], 'call'>,
  method: string,
  params?: { baseUrl: string; model: string; apiKey?: string }
): Promise<RuntimeRpcSuccess<DictationServerStatus | DictationServerSetResult>> {
  try {
    return params === undefined
      ? await client.call<DictationServerStatus>(method)
      : await client.call<DictationServerSetResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server cannot use a dictation server yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
}

export const SPEECH_DICTATION_SERVER_HANDLERS: Record<string, CommandHandler> = {
  'speech dictation-server status': async ({ client, json }) => {
    printResult(
      await callDictationServerMethod(client, 'speech.dictationServer.status'),
      json,
      formatDictationServerStatus
    )
  },
  'speech dictation-server set': async ({ client, flags, json }) => {
    const params = {
      baseUrl: getRequiredStringFlag(flags, 'base-url'),
      model: getRequiredStringFlag(flags, 'model')
    }
    // Keys come only from stdin, never argv.
    const apiKey =
      flags.get('key-stdin') === true
        ? await readApiKeyFromStdin({
            name: 'a dictation server key',
            pipeExample:
              'printf %s "$KEY" | orca speech dictation-server set --base-url … --model … --key-stdin',
            maxLength: OPENAI_SPEECH_KEY_MAX_LENGTH
          })
        : undefined
    const result = await callDictationServerMethod(
      client,
      'speech.dictationServer.set',
      apiKey === undefined ? params : { ...params, apiKey }
    )
    printResult(result, json, formatDictationServerStatus)
  },
  'speech dictation-server clear': async ({ client, json }) => {
    printResult(
      await callDictationServerMethod(client, 'speech.dictationServer.clear'),
      json,
      formatDictationServerStatus
    )
  }
}
