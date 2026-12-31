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
import { readSecretFromStdin } from '../arguments/stdin-secret'

function formatKeyStatus(status: OpenAiSpeechKeyStatus): string {
  if (!status.configured) {
    return 'No OpenAI key for voice dictation on this host.'
  }
  return status.protection === 'plaintext'
    ? 'OpenAI key saved on this host, unencrypted: this host cannot seal secrets.'
    : 'OpenAI key saved on this host.'
}

export function readOpenAiKeyFromStdin(
  stdin?: AsyncIterable<unknown> & { isTTY?: boolean }
): Promise<string> {
  return readSecretFromStdin(
    {
      label: 'key',
      name: 'an OpenAI key',
      pipeExample: 'printf %s "$OPENAI_API_KEY" | orca speech openai-key set',
      maxLength: OPENAI_SPEECH_KEY_MAX_LENGTH
    },
    stdin
  )
}

type OpenAiKeyMethod = Extract<TypedReplyMethod, `speech.openAiKey.${string}`>

export async function callOpenAiKeyMethod<Method extends OpenAiKeyMethod>(
  client: Pick<HandlerContext['client'], 'call'>,
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
export async function callOpenAiKeyMethod(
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
    const result = await callOpenAiKeyMethod(client, 'speech.openAiKey.status')
    printResult(result, json, formatKeyStatus)
  },
  'speech openai-key set': async ({ client, json }) => {
    const apiKey = await readOpenAiKeyFromStdin()
    const result = await callOpenAiKeyMethod(client, 'speech.openAiKey.set', { apiKey })
    printResult(result, json, formatKeyStatus)
  },
  'speech openai-key clear': async ({ client, json }) => {
    const result = await callOpenAiKeyMethod(client, 'speech.openAiKey.clear')
    printResult(result, json, formatKeyStatus)
  }
}
