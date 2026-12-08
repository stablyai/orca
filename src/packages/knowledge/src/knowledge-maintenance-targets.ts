import { knowledgeScopeSchema } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeBinding } from '../../../shared/knowledge/knowledge-binding'
import type { KnowledgeRegistry } from './knowledge-registry'
import type {
  KnowledgeMaintenancePass,
  KnowledgeMaintenanceResult
} from './knowledge-maintenance-state'
import { openKnowledgeStoreLocation } from './knowledge-store-location'
import { KnowledgeStore } from './knowledge-store'

export function knowledgeMaintenanceFailure(
  vaultId: string,
  error: unknown
): KnowledgeMaintenanceResult {
  return {
    vaultId,
    state: 'failed',
    visited: 0,
    linked: 0,
    resumed: 0,
    ambiguous: 0,
    noSubject: 0,
    warning: (error instanceof Error ? error.message : String(error)).slice(0, 1000)
  }
}

export async function openKnowledgeMaintenanceStore(
  registry: KnowledgeRegistry,
  binding: KnowledgeBinding
) {
  const identity = registry.store(binding.vaultId)
  const opened = await openKnowledgeStoreLocation(binding, identity.manifest, identity.statePath)
  return { opened, store: new KnowledgeStore(binding.folder, opened) }
}

export async function knowledgeMaintenanceTargets(
  registry: KnowledgeRegistry,
  botIds: readonly string[],
  assertCurrent: () => void
): Promise<Pick<KnowledgeMaintenancePass, 'targets' | 'results'>> {
  const targets: KnowledgeMaintenancePass['targets'] = []
  const results: KnowledgeMaintenanceResult[] = []
  const seen = new Set<string>()
  for (const botId of [...new Set(botIds)].sort()) {
    assertCurrent()
    registry.assertCurrent()
    const binding = registry.binding(botId)
    if (
      !binding ||
      binding.state !== 'ready' ||
      !binding.writesEnabled ||
      seen.has(binding.vaultId)
    ) {
      continue
    }
    seen.add(binding.vaultId)
    try {
      const { opened, store } = await openKnowledgeMaintenanceStore(registry, binding)
      try {
        const scopes = new Map([['private', knowledgeScopeSchema.parse({ visibility: 'private' })]])
        for (const row of opened.db
          .prepare("SELECT scope FROM partitions WHERE state='ready' ORDER BY scope")
          .all()) {
          const key = String(row.scope)
          const scope = knowledgeScopeSchema.parse(
            key === 'private'
              ? { visibility: 'private' }
              : {
                  visibility: 'conversation',
                  sessionId: key.startsWith('conversations/')
                    ? key.slice('conversations/'.length)
                    : ''
                }
          )
          scopes.set(key, scope)
        }
        for (const scope of scopes.values()) {
          targets.push({ botId, vaultId: binding.vaultId, revision: binding.revision, scope })
        }
      } finally {
        store.close()
      }
    } catch (error) {
      assertCurrent()
      results.push(knowledgeMaintenanceFailure(binding.vaultId, error))
    }
  }
  return { targets, results }
}
