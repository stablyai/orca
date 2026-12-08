import { knowledgeRelinkSchema } from '../../shared/knowledge/knowledge-relink'
import {
  knowledgeUploadSchema,
  knowledgeAttachFileSchema
} from '../../shared/knowledge/knowledge-attachment'
import { knowledgeMutationSchema } from '../../shared/knowledge/knowledge-mutation'
import { knowledgeRecoverySchema } from '../../shared/knowledge/knowledge-recovery'
import { knowledgeQuerySchema } from '../../shared/knowledge/knowledge-query'
import { knowledgeRememberSchema } from '../../shared/knowledge/knowledge-remember'
import { knowledgeSavePageSchema } from '../../shared/knowledge/knowledge-save'
import type { CommandHandler } from '../dispatch/dispatch'
import { getFlagOrStdinPayload, readStdin } from '../arguments/flag-or-stdin-payload'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'

export const BOT_KNOWLEDGE_HANDLERS: Record<string, CommandHandler> = {
  'bot knowledge relink': async ({ flags, client, json }) => {
    const input = knowledgeRelinkSchema.parse(
      JSON.parse(await getFlagOrStdinPayload(flags, 'value'))
    )
    const response = await client.call('bots.knowledge.sessionRelink', { input })
    printResult(response, json, (value) => JSON.stringify(value, null, 2))
  },
  'bot knowledge attach-file': async ({ flags, client, json }) => {
    const input = knowledgeAttachFileSchema.parse(
      JSON.parse(await getFlagOrStdinPayload(flags, 'value'))
    )
    const response = await client.call(
      'bots.knowledge.sessionAttachFile',
      { input },
      { timeoutMs: 15 * 60_000 }
    )
    printResult(response, json, (value) => JSON.stringify(value, null, 2))
  },
  'bot knowledge attach': async ({ flags, client, json }) => {
    const input = knowledgeUploadSchema.parse(
      JSON.parse(await getFlagOrStdinPayload(flags, 'value'))
    )
    const response = await client.call('bots.knowledge.sessionAttach', { input })
    printResult(response, json, (value) => JSON.stringify(value, null, 2))
  },
  'bot knowledge pre-compact': async ({ client }) => {
    let answer: { continue: boolean; stopReason?: string }
    try {
      const event = JSON.parse(await readStdin('provider preservation event'))
      if (event.hook_event_name === 'PreCompact' && event.trigger !== 'auto') {
        answer = { continue: true }
      } else {
        if (event.hook_event_name !== 'PreCompact') {
          throw new Error('Unsupported preservation event')
        }
        await client.call('bots.knowledge.preCompact', {}, { timeoutMs: 122_000 })
        answer = { continue: true }
      }
    } catch {
      answer = {
        continue: false,
        stopReason: 'Orca Knowledge preservation did not complete; compaction was not authorized.'
      }
    }
    process.stdout.write(`${JSON.stringify(answer)}\n`)
  },
  'bot knowledge mutate': async ({ flags, client, json }) => {
    const input = knowledgeMutationSchema.parse(
      JSON.parse(await getFlagOrStdinPayload(flags, 'value'))
    )
    const response = await client.call('bots.knowledge.sessionMutation', { input })
    printResult(response, json, (value) => JSON.stringify(value, null, 2))
  },
  'bot knowledge recover': async ({ flags, client, json }) => {
    const input = knowledgeRecoverySchema.parse(
      JSON.parse(await getFlagOrStdinPayload(flags, 'value'))
    )
    const response = await client.call('bots.knowledge.sessionRecovery', { input })
    printResult(response, json, (value) => JSON.stringify(value, null, 2))
  },
  'bot knowledge remember': async ({ flags, client, json }) => {
    const input = knowledgeRememberSchema.parse(
      JSON.parse(await getFlagOrStdinPayload(flags, 'value'))
    )
    const response = await client.call('bots.knowledge.sessionRemember', { input })
    printResult(response, json, (value) => JSON.stringify(value, null, 2))
  },
  'bot knowledge query': async ({ flags, client, json }) => {
    const input = knowledgeQuerySchema.parse(
      JSON.parse(await getFlagOrStdinPayload(flags, 'value'))
    )
    const response = await client.call('bots.knowledge.sessionQuery', { input })
    printResult(response, json, (value) => JSON.stringify(value, null, 2))
  },
  'bot knowledge save-page': async ({ flags, client, json }) => {
    let value: unknown
    try {
      value = JSON.parse(await getFlagOrStdinPayload(flags, 'value'))
    } catch {
      throw new RuntimeClientError('invalid_argument', 'Knowledge input must be JSON')
    }
    const input = knowledgeSavePageSchema.parse(value)
    const response = await client.call('bots.knowledge.sessionSave', { input })
    printResult(response, json, (result) => JSON.stringify(result, null, 2))
  }
}
