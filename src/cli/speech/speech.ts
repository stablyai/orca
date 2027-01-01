import {
  HOSTS_BEFORE,
  isMethodMissing,
  isMethodUnknown
} from '../../shared/older-versions/hosts-before'
import type { OpenAiSpeechKeyStatus } from '../../shared/rpc-contract/speech/speech-rpc-results'
import type { RpcResultByMethod } from '../../shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '../../shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '../../shared/rpc-contract/rpc-typed-call'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { OPENAI_SPEECH_KEY_MAX_LENGTH } from '../../shared/rpc-contract/speech/speech-params'
import {
  MAX_DICTATION_VOCABULARY_LIMIT,
  type DictationVocabularySnapshot
} from '../../shared/speech/dictation/dictation-vocabulary-types'
import { getOptionalStringFlag } from '../arguments/flags'
import { readApiKeyFromStdin } from '../arguments/stdin-api-key'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalWorktreeSelector } from '../workspace-selection/workspace-selector'

function formatKeyStatus(status: OpenAiSpeechKeyStatus): string {
  if (!status.configured) {
    return 'No OpenAI key for voice dictation on this host.'
  }
  return status.protection === 'plaintext'
    ? 'OpenAI key saved on this host, unencrypted: this host cannot seal secrets.'
    : 'OpenAI key saved on this host.'
}

export function formatDictationVocabulary(snapshot: DictationVocabularySnapshot): string {
  if (!snapshot.worktreeId) {
    return 'No active Orca workspace.'
  }
  if (!snapshot.shared) {
    return [
      'Dictation vocabulary sharing is off for this project.',
      'Enable "Share dictation vocabulary" in Project Settings to expose sanitized symbol terms and spoken aliases to external dictation tools.'
    ].join('\n')
  }
  const header = `Revision ${snapshot.revision} (expires ${snapshot.expiresAt})`
  if (snapshot.entries.length === 0) {
    return `${header}\nNo dictation vocabulary entries for this workspace.`
  }
  const lines = snapshot.entries.map((entry) => {
    const aliasText = entry.aliases.length > 0 ? `  [${entry.aliases.join(', ')}]` : ''
    return `${entry.term}${aliasText}  (${entry.source})`
  })
  return [header, ...lines].join('\n')
}

function parseVocabularyLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined
  }
  if (!/^\d+$/.test(raw)) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--limit must be an integer between 1 and ${MAX_DICTATION_VOCABULARY_LIMIT}.`
    )
  }
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DICTATION_VOCABULARY_LIMIT) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--limit must be an integer between 1 and ${MAX_DICTATION_VOCABULARY_LIMIT}.`
    )
  }
  return parsed
}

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

export async function handleSpeechVocabulary(
  {
    flags,
    client,
    json
  }: Pick<HandlerContext, 'flags' | 'json'> & {
    client: Pick<HandlerContext['client'], 'call'>
  },
  resolveWorktree?: () => Promise<string | undefined>
): Promise<void> {
  const limit = parseVocabularyLimit(getOptionalStringFlag(flags, 'limit'))
  const hasExplicitWorktree = getOptionalStringFlag(flags, 'worktree') !== undefined
  const worktree = hasExplicitWorktree && resolveWorktree ? await resolveWorktree() : undefined
  const params = {
    ...(worktree ? { worktree } : {}),
    ...(limit !== undefined ? { limit } : {})
  }
  let result: RuntimeRpcSuccess<DictationVocabularySnapshot>
  try {
    result = await client.call<DictationVocabularySnapshot>('speech.dictation.vocabulary', params)
  } catch (error) {
    if (isMethodUnknown(error)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server does not support dictation vocabulary queries yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
  printResult(result, json, formatDictationVocabulary)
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
  },
  'speech vocabulary': (ctx) =>
    handleSpeechVocabulary(ctx, () =>
      getOptionalWorktreeSelector(ctx.flags, 'worktree', ctx.cwd, ctx.client)
    )
}
