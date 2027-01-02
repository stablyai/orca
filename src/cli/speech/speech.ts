import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { OpenAiSpeechKeyStatus } from '#shared/rpc-contract/speech/speech-rpc-results'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { OPENAI_SPEECH_KEY_MAX_LENGTH } from '../../shared/rpc-contract/speech/speech-params'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'

function formatKeyStatus(status: OpenAiSpeechKeyStatus, service = 'OpenAI'): string {
  if (!status.configured) {
    return `No ${service} key for voice dictation on this host.`
  }
  return status.protection === 'plaintext'
    ? `${service} key saved on this host, unencrypted: this host cannot seal secrets.`
    : `${service} key saved on this host.`
}

const formatDeepgramKeyStatus = (status: OpenAiSpeechKeyStatus): string =>
  formatKeyStatus(status, 'Deepgram')

export function readOpenAiKeyFromStdin(
  stdin?: AsyncIterable<unknown> & { isTTY?: boolean }
): Promise<string> {
  return readApiKeyFromStdin(
    {
      name: 'an OpenAI key',
      pipeExample: 'printf %s "$OPENAI_API_KEY" | orca speech openai-key set',
      maxLength: OPENAI_SPEECH_KEY_MAX_LENGTH
    },
    stdin
  )
}

type SpeechKeyMethod = Extract<
  TypedReplyMethod,
  `speech.openAiKey.${string}` | `speech.deepgramKey.${string}`
>

export async function callSpeechKeyMethod<Method extends SpeechKeyMethod>(
  client: Pick<HandlerContext['client'], 'call'>,
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
export async function callSpeechKeyMethod(
  client: Pick<HandlerContext['client'], 'call'>,
  method: string,
  params?: { apiKey: string }
): Promise<RuntimeRpcSuccess<unknown>> {
  try {
    return params === undefined
      ? await client.call<unknown>(method)
      : await client.call<unknown>(method, params)
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_236)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server cannot store a voice dictation key yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
}

export const SPEECH_HANDLERS: Record<string, CommandHandler> = {
  'speech openai-key status': async ({ client, json }) => {
    const result = await callSpeechKeyMethod(client, 'speech.openAiKey.status')
    printResult(result, json, (status) => formatKeyStatus(status))
  },
  'speech openai-key set': async ({ client, json }) => {
    const apiKey = await readOpenAiKeyFromStdin()
    const result = await callSpeechKeyMethod(client, 'speech.openAiKey.set', { apiKey })
    printResult(result, json, (status) => formatKeyStatus(status))
  },
  'speech openai-key clear': async ({ client, json }) => {
    const result = await callSpeechKeyMethod(client, 'speech.openAiKey.clear')
    printResult(result, json, (status) => formatKeyStatus(status))
  },
  'speech deepgram-key status': async ({ client, json }) => {
    const result = await callSpeechKeyMethod(client, 'speech.deepgramKey.status')
    printResult(result, json, formatDeepgramKeyStatus)
  },
  'speech deepgram-key set': async ({ client, json }) => {
    const apiKey = await readApiKeyFromStdin({
      name: 'a Deepgram key',
      pipeExample: 'printf %s "$DEEPGRAM_API_KEY" | orca speech deepgram-key set',
      maxLength: OPENAI_SPEECH_KEY_MAX_LENGTH
    })
    const result = await callSpeechKeyMethod(client, 'speech.deepgramKey.set', { apiKey })
    printResult(result, json, formatDeepgramKeyStatus)
  },
  'speech deepgram-key clear': async ({ client, json }) => {
    const result = await callSpeechKeyMethod(client, 'speech.deepgramKey.clear')
    printResult(result, json, formatDeepgramKeyStatus)
  }
}
