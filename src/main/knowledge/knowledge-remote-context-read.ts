import type { z } from 'zod'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { knowledgeRemoteSessionContextSchema } from '../../shared/knowledge/knowledge-remote-protocol'
import { readKnowledgeMemoryBinding } from './knowledge-storage-authority'
import {
  knowledgeMemoryContextSchema,
  type KnowledgeContextText
} from '../../shared/knowledge/knowledge-memory-context'
import type { KnowledgeInvocationAuthority } from './knowledge-worker-client'
import { knowledgeRuntime } from './knowledge-runtime'
import { knowledgeDigest } from './knowledge-record-codec'
import { renderKnowledgeSessionContext } from './knowledge-context-guidance'

export async function readRemoteKnowledgeContext(
  runtime: Pick<OrcaRuntimeService, 'bots'>,
  input: z.infer<typeof knowledgeRemoteSessionContextSchema>,
  authority: KnowledgeInvocationAuthority,
  inheritIndexContextKey?: string
): Promise<KnowledgeContextText | null> {
  const target = knowledgeRuntime()
  const binding = await readKnowledgeMemoryBinding(target, authority)
  if (!binding) {
    return null
  }
  authority.expectedBinding = { vaultId: binding.vaultId, revision: binding.revision }
  const bot = runtime.bots.list().find((bot) => bot.id === authority.audience.botId)
  const projectKeys = bot?.projectId ? [bot.projectId] : []
  const contextKey = knowledgeDigest(JSON.stringify([binding.vaultId, input.contextKey]))
  const includeIndex = input.includeIndex && input.at > 0 && input.heldIndexKey !== contextKey
  const result = knowledgeMemoryContextSchema.parse(
    await target.worker.call(
      {
        operation: 'memoryContext',
        registryDirectory: target.registryDirectory,
        input: {
          at: input.at,
          message: input.message,
          includeIndex,
          projectKeys,
          contextKey,
          ...(inheritIndexContextKey
            ? {
                inheritIndexContextKey: knowledgeDigest(
                  JSON.stringify([binding.vaultId, inheritIndexContextKey])
                )
              }
            : {})
        }
      },
      authority
    )
  )
  await authority.revalidate?.()
  const text = renderKnowledgeSessionContext(result, includeIndex, projectKeys, input.includeRecall)
  return text
    ? {
        text,
        writesEnabled: result.writesEnabled,
        ...(includeIndex && result.privateAccess && result.index ? { indexKey: contextKey } : {})
      }
    : null
}
