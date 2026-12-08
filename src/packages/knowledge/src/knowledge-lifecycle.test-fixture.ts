import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import { KnowledgeRegistry } from './knowledge-registry'
import { openKnowledgeStoreLocation } from './knowledge-store-location'
import { KnowledgeStore } from './knowledge-store'
import { knowledgeRememberSchema } from '../../../shared/knowledge/knowledge-remember'

export async function knowledgeLifecycleFixture() {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-lifecycle-'))
  const folder = join(directory, 'vault')
  await mkdir(folder)
  const registry = await KnowledgeRegistry.open(join(directory, 'registry'), true)
  if (!registry) {
    throw new Error('Knowledge registry did not initialize')
  }
  const configured = await registry.configure({
    botId: 'garden-bot',
    folder,
    create: false,
    writesEnabled: true,
    expectedRevision: null,
    requestId: randomUUID()
  })
  let opened = await openKnowledgeStoreLocation(
    configured.binding,
    configured.manifest,
    configured.statePath
  )
  let store = new KnowledgeStore(folder, opened)
  registry.ready(configured.binding.vaultId)
  const access = {
    agentId: 'garden-bot',
    scope: { visibility: 'private' as const },
    writesEnabled: true,
    assertCurrent: () => {}
  }
  const fingerprint = (await store.read(access)).ontology!.fingerprint
  const fence = () => ({
    requestId: randomUUID(),
    expectedVaultId: configured.binding.vaultId,
    expectedOntologyFingerprint: fingerprint
  })
  const target = (record: KnowledgeRecord) => ({
    id: record.metadata.id,
    expectedRevision: record.metadata.revision,
    expectedHash: record.hash
  })
  return {
    registry,
    folder,
    access,
    fence,
    target,
    get store() {
      return store
    },
    get journal() {
      return opened.journal
    },
    async page(title: string, fields = {}, aliases: string[] = []) {
      const receipt = await store.savePage(
        { ...fence(), title, type: 'project', body: `## State\n${title} state.`, fields, aliases },
        access
      )
      return (await store.read(access)).current.find(
        (record) => record.metadata.id === receipt.items![0]!.id
      )!
    },
    async remember(subject: KnowledgeRecord, text: string) {
      const receipt = await store.remember(
        knowledgeRememberSchema.parse({
          attribution: 'Seeded owner conversation',
          excerpt: text,
          items: [{ text, kind: 'decision', origin: 'source', subject: subject.metadata.id }]
        }),
        access
      )
      return (await store.read(access)).current.find(
        (record) => record.metadata.id === receipt.items![0]!.id
      )!
    },
    async reopen() {
      store.close()
      const binding = registry.binding('garden-bot')!
      opened = await openKnowledgeStoreLocation(binding, configured.manifest, configured.statePath)
      store = new KnowledgeStore(folder, opened)
    },
    async close() {
      store.close()
      registry.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
}
