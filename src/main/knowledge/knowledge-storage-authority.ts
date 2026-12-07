import { knowledgeBindingSchema } from '../../shared/knowledge/knowledge-binding'
import {
  knowledgeAccessStampSchema,
  type KnowledgeAccessStamp
} from '../../shared/knowledge/knowledge-access'
import type { KnowledgeWorkerClient, KnowledgeInvocationAuthority } from './knowledge-worker-client'

export async function pinKnowledgeStorageAuthority(
  target: { worker: Pick<KnowledgeWorkerClient, 'call'>; registryDirectory: string },
  host: KnowledgeInvocationAuthority
): Promise<KnowledgeInvocationAuthority & { revalidate: () => Promise<void> }> {
  const raw = { ...host, revalidate: undefined }
  const probe = async (signal: AbortSignal | undefined): Promise<KnowledgeAccessStamp> => {
    await host.revalidate?.()
    host.assertCurrent()
    return knowledgeAccessStampSchema.parse(
      await target.worker.call(
        { operation: 'authorization', registryDirectory: target.registryDirectory },
        { ...raw, signal }
      )
    )
  }
  const initial = await probe(host.signal)
  let revoked = false
  const pinned: KnowledgeInvocationAuthority & { revalidate: () => Promise<void> } = {
    ...host,
    expectedAccess: initial,
    assertCurrent: () => {
      host.assertCurrent()
      if (revoked) {
        throw new Error('Knowledge storage access changed or is unavailable')
      }
    },
    revalidate: async () => {
      if (revoked) {
        throw new Error('Knowledge storage access changed or is unavailable')
      }
      try {
        const current = await probe(pinned.signal)
        if (
          current.vaultId !== initial.vaultId ||
          current.revision !== initial.revision ||
          current.grant !== initial.grant
        ) {
          throw new Error('Knowledge storage authority changed')
        }
      } catch (error) {
        revoked = true
        throw new Error('Knowledge storage access changed or is unavailable', { cause: error })
      }
    }
  }
  return pinned
}

export async function readKnowledgeMemoryBinding(
  target: { worker: Pick<KnowledgeWorkerClient, 'call'>; registryDirectory: string },
  host: KnowledgeInvocationAuthority
): Promise<{ vaultId: string; revision: number } | null> {
  if (host.expectedAccess) {
    return { vaultId: host.expectedAccess.vaultId, revision: host.expectedAccess.revision }
  }
  const binding = knowledgeBindingSchema
    .nullable()
    .parse(
      await target.worker.call(
        { operation: 'binding', registryDirectory: target.registryDirectory },
        host
      )
    )
  return binding?.state === 'ready' ? binding : null
}
