import { runKnowledgeMaintenance } from './knowledge-maintenance'
import { knowledgeMemoryFlushSchema } from '../../../shared/knowledge/knowledge-memory-flush'
import { knowledgeAccessStampSchema } from '../../../shared/knowledge/knowledge-access'
import { join } from 'node:path'
import type {
  KnowledgeWorkerRequest,
  KnowledgeWorkerAuthority
} from '../../../shared/knowledge/knowledge-worker-protocol'
import { knowledgeConfigureSchema } from '../../../shared/knowledge/knowledge-binding'
import { knowledgeSavePageSchema } from '../../../shared/knowledge/knowledge-save'
import { boundedKnowledgeResponse } from './knowledge-query'
import { KnowledgeRegistry } from './knowledge-registry'
import { KnowledgeStore, type KnowledgeStoreAccess } from './knowledge-store'
import { openKnowledgeStoreLocation } from './knowledge-store-location'

function assertAuthority(authority: KnowledgeWorkerAuthority): void {
  if (
    !(authority.revocation instanceof SharedArrayBuffer) ||
    authority.revocation.byteLength !== 4 ||
    Atomics.load(new Int32Array(authority.revocation), 0) !== 0
  ) {
    throw new Error('Knowledge authority is missing or revoked')
  }
}

export class KnowledgeWorkerService {
  private readonly registries = new Map<string, KnowledgeRegistry>()
  private readonly stores = new Map<string, KnowledgeStore>()

  private async registry(directory: string, provision: boolean): Promise<KnowledgeRegistry | null> {
    const known = this.registries.get(directory)
    if (known) {
      known.assertCurrent()
      return known
    }
    const registry = await KnowledgeRegistry.open(directory, provision)
    if (registry) {
      this.registries.set(directory, registry)
    }
    return registry
  }

  async handle(request: KnowledgeWorkerRequest): Promise<unknown> {
    const { authority } = request
    assertAuthority(authority)
    const memoryFlush = authority.memoryFlush
      ? knowledgeMemoryFlushSchema.parse(authority.memoryFlush)
      : undefined
    if (
      memoryFlush &&
      (request.operation === 'configure' ||
        request.operation === 'mutate' ||
        request.operation === 'attach' ||
        request.operation === 'attachPinned' ||
        (request.operation === 'relink' && !request.input.dryRun) ||
        (request.operation === 'recover' && request.input.operation === 'resume'))
    ) {
      throw new Error('Knowledge memory flush permits only remember and save_page persistence')
    }
    if (request.operation === 'maintenance') {
      if (
        authority.audience.kind !== 'operator' ||
        authority.audience.botId !== 'knowledge-maintenance' ||
        !authority.writesEnabled ||
        memoryFlush
      ) {
        throw new Error('Knowledge maintenance requires host-owned maintenance authority')
      }
      const registry = await this.registry(request.registryDirectory, false)
      if (!registry) {
        return { state: 'unconfigured', nextSlot: null, wakeAt: request.input.now + 60_000 }
      }
      return runKnowledgeMaintenance(registry, request.input, () => assertAuthority(authority))
    }
    const botId = authority.audience.botId
    if (request.operation === 'configure') {
      if (authority.audience.kind !== 'operator') {
        throw new Error('Only the owner configures Knowledge folders in Orca')
      }
      const input = knowledgeConfigureSchema.parse(request.input)
      if (input.botId !== botId) {
        throw new Error('Knowledge configuration does not match the selected bot')
      }
      const registry = await this.registry(request.registryDirectory, true)
      if (!registry) {
        throw new Error('Knowledge registry did not initialize')
      }
      assertAuthority(authority)
      registry.assertCurrent()
      const configured = await registry.configure(input)
      const key = join(request.registryDirectory, configured.binding.vaultId)
      if (!this.stores.has(key)) {
        const location = await openKnowledgeStoreLocation(
          configured.binding,
          configured.manifest,
          configured.statePath
        )
        this.stores.set(key, new KnowledgeStore(configured.binding.folder, location))
      }
      assertAuthority(authority)
      registry.ready(configured.binding.vaultId)
      return registry.binding(botId)
    }
    const registry = await this.registry(request.registryDirectory, false)
    const binding = registry?.binding(botId) ?? null
    assertAuthority(authority)
    if (request.operation === 'binding') {
      return binding
    }
    if (!registry || !binding || binding.state !== 'ready') {
      throw new Error('No ready Knowledge folder is configured for this bot')
    }
    const expected = authority.expectedBinding
    const assertCurrent = () => {
      assertAuthority(authority)
      registry.assertCurrent()
      const current = registry.binding(botId)
      if (
        !current ||
        current.vaultId !== binding.vaultId ||
        current.revision !== binding.revision ||
        (expected &&
          (expected.vaultId !== current.vaultId || expected.revision !== current.revision))
      ) {
        throw new Error('Knowledge folder binding changed during this operation')
      }
    }
    assertCurrent()
    const audience = authority.audience
    const grant =
      audience.kind === 'conversation' ? registry.grant(binding.vaultId, audience.sessionKey) : null
    const stamp = { vaultId: binding.vaultId, revision: binding.revision, grant }
    if (authority.expectedAccess) {
      const expectedAccess = knowledgeAccessStampSchema.parse(authority.expectedAccess)
      if (
        stamp.vaultId !== expectedAccess.vaultId ||
        stamp.revision !== expectedAccess.revision ||
        stamp.grant !== expectedAccess.grant
      ) {
        throw new Error('Knowledge storage access changed during operation')
      }
    }
    if (
      request.operation === 'attachPinned' &&
      JSON.stringify(knowledgeAccessStampSchema.parse(request.access)) !== JSON.stringify(stamp)
    ) {
      throw new Error('Knowledge file attachment access changed during the source read')
    }
    const access: KnowledgeStoreAccess = {
      agentId: botId,
      ...(memoryFlush ? { memoryFlush } : {}),
      scope:
        audience.kind === 'conversation' && !grant
          ? { visibility: 'conversation', sessionId: audience.sessionId }
          : { visibility: 'private' },
      writesEnabled:
        authority.writesEnabled &&
        binding.writesEnabled &&
        audience.kind !== 'operator' &&
        grant !== 'read',
      assertCurrent: () => {
        assertCurrent()
        if (
          audience.kind === 'conversation' &&
          registry.grant(binding.vaultId, audience.sessionKey) !== grant
        ) {
          throw new Error('Knowledge conversation grant changed during this operation')
        }
      }
    }
    const key = join(request.registryDirectory, binding.vaultId)
    let store = this.stores.get(key)
    if (!store) {
      const { manifest, statePath } = registry.store(binding.vaultId)
      const location = await openKnowledgeStoreLocation(binding, manifest, statePath)
      store = new KnowledgeStore(binding.folder, location)
      this.stores.set(key, store)
    }
    if (request.operation === 'fileAuthorization') {
      await store.authorize(access)
      access.assertCurrent()
      return {
        access: stamp,
        writesEnabled: access.writesEnabled,
        memoryFlush: Boolean(memoryFlush)
      }
    }
    if (request.operation === 'authorization') {
      await store.authorize(access)
      access.assertCurrent()
      return knowledgeAccessStampSchema.parse(stamp)
    }
    if (request.operation === 'recordLocation') {
      if (audience.kind !== 'operator') {
        throw new Error('Only the owner’s Orca view opens Knowledge files')
      }
      const catalog = await store.read(access)
      const record = catalog.current.find((item) => item.metadata.id === request.input.id)
      if (!record || !record.hash.startsWith(request.input.expectedHash)) {
        throw new Error('Knowledge record changed or is unavailable; refresh before opening')
      }
      access.assertCurrent()
      return { filePath: join(binding.folder, 'private', record.path) }
    }
    const result =
      request.operation === 'relink'
        ? await store.relink(request.input, access)
        : request.operation === 'attach' || request.operation === 'attachPinned'
          ? await store.attach(request.input, access)
          : request.operation === 'memoryContext'
            ? await store.memoryContext(request.input, access)
            : request.operation === 'read'
              ? await store.read(access)
              : request.operation === 'mutate'
                ? await store.mutate(request.input, access)
                : request.operation === 'recover'
                  ? await store.recover(request.input, access)
                  : request.operation === 'remember'
                    ? await store.remember(request.input, access)
                    : request.operation === 'query'
                      ? await store.query(request.input, access)
                      : await store.savePage(knowledgeSavePageSchema.parse(request.input), access)
    access.assertCurrent()
    if (
      request.operation === 'query' &&
      request.input.operation === 'status' &&
      audience.kind !== 'conversation' &&
      typeof result === 'object' &&
      result !== null
    ) {
      return boundedKnowledgeResponse({
        ...result,
        folder: binding.folder
      })
    }
    return result
  }

  close(): void {
    for (const store of this.stores.values()) {
      store.close()
    }
    for (const registry of this.registries.values()) {
      registry.close()
    }
    this.stores.clear()
    this.registries.clear()
  }
}
