import { relinkKnowledgeClaims } from './knowledge-relink'
import {
  knowledgeRelinkSchema,
  type KnowledgeRelinkInput
} from '../../shared/knowledge/knowledge-relink'
import { queryKnowledgeSource } from './knowledge-source'
import type { KnowledgeUpload } from '../../shared/knowledge/knowledge-attachment'
import { attachKnowledgeChunks } from './knowledge-attach'
import { readKnowledgeAttachment } from './knowledge-attachment-read'
import type { KnowledgeMemoryFlush } from '../../shared/knowledge/knowledge-memory-flush'
import { knowledgeSaveRequest, knowledgeRememberRequestId } from './knowledge-publication-request'
import {
  knowledgeMemoryContextInputSchema,
  type KnowledgeMemoryContextInput
} from '../../shared/knowledge/knowledge-memory-context'
import { projectKnowledgeMemoryContext } from './knowledge-memory-context'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import type { KnowledgeScope } from '../../shared/knowledge/knowledge-record'
import type { KnowledgePublicationReceipt } from '../../shared/knowledge/knowledge-publication'
import {
  knowledgeSavePageSchema,
  type KnowledgeSavePageInput
} from '../../shared/knowledge/knowledge-save'
import {
  emptyKnowledgeCatalog,
  readKnowledgeCatalog,
  type KnowledgeCatalog
} from './knowledge-catalog'
import { prepareKnowledgePagePublication } from './knowledge-save-page'
import { KnowledgePublisher } from './knowledge-publisher'
import type { openKnowledgeStoreLocation } from './knowledge-store-location'
import { KnowledgeGitOutbox } from './knowledge-git-outbox'
import { KnowledgePartitions } from './knowledge-partitions'
import { knowledgeQuerySchema, type KnowledgeQuery } from '../../shared/knowledge/knowledge-query'
import { readKnowledgeEvidencePassage } from './knowledge-evidence-read'
import {
  boundedKnowledgeResponse,
  queryKnowledgeCatalog,
  knowledgeQueryIncludesInactive
} from './knowledge-query'
import { prepareKnowledgeRemember } from './knowledge-remember'
import type {
  KnowledgeMutation,
  PreparedKnowledgePublication
} from '../../shared/knowledge/knowledge-mutation'
import { recoverKnowledgeMutation } from './knowledge-recovery'
import {
  knowledgeRecoverySchema,
  type KnowledgeRecovery
} from '../../shared/knowledge/knowledge-recovery'
import { publishKnowledgeLifecycleMutation } from './knowledge-lifecycle'
import {
  publishKnowledgeMutation,
  type KnowledgeMutationContext
} from './knowledge-mutation-publisher'
import {
  knowledgeRememberSchema,
  type KnowledgeRememberInput
} from '../../shared/knowledge/knowledge-remember'

export type KnowledgeStoreAccess = {
  agentId: string
  memoryFlush?: KnowledgeMemoryFlush
  scope: KnowledgeScope
  writesEnabled: boolean
  assertCurrent: () => void
}
const lanes = new Map<string, Promise<void>>()

export class KnowledgeStore {
  private readonly publisher: KnowledgePublisher
  private readonly git: KnowledgeGitOutbox
  private readonly partitions: KnowledgePartitions

  constructor(
    private readonly root: string,
    private readonly opened: Awaited<ReturnType<typeof openKnowledgeStoreLocation>>
  ) {
    this.publisher = new KnowledgePublisher(root, opened.journal)
    this.git = new KnowledgeGitOutbox(root, opened.db)
    this.partitions = new KnowledgePartitions(root, opened.db)
  }

  private run<T>(
    access: KnowledgeStoreAccess,
    write: boolean,
    operation: () => Promise<T>
  ): Promise<T> {
    return runKeyedSerializedOperation(lanes, this.root, async () => {
      access.assertCurrent()
      await this.opened.assertLocation()
      if (write && !access.writesEnabled) {
        throw new Error('Knowledge writes are disabled for this session')
      }
      const manifest = await this.publisher.manifest()
      if (manifest.vaultId !== this.opened.manifest.vaultId) {
        throw new Error('Knowledge store identity changed')
      }
      const result = await operation()
      access.assertCurrent()
      await this.opened.assertLocation()
      const after = await this.publisher.manifest()
      if (
        after.vaultId !== manifest.vaultId ||
        (!write &&
          (after.generation !== manifest.generation ||
            after.publicationId !== manifest.publicationId))
      ) {
        throw new Error('Knowledge store identity changed during operation')
      }
      access.assertCurrent()
      return result
    })
  }

  authorize(access: KnowledgeStoreAccess): Promise<void> {
    return this.run(access, false, async () => undefined)
  }

  private async catalog(
    access: KnowledgeStoreAccess,
    includeInactive = false
  ): Promise<KnowledgeCatalog> {
    this.opened.journal.assertReadable()
    this.opened.journal.assertCheckpoint(await this.publisher.manifest())
    if (!(await this.partitions.ensure(access.scope, false))) {
      return emptyKnowledgeCatalog()
    }
    return readKnowledgeCatalog(
      this.root,
      access.scope,
      Date.now(),
      this.opened.journal.guards(access.scope),
      includeInactive
    )
  }

  read(access: KnowledgeStoreAccess): Promise<KnowledgeCatalog> {
    return this.run(access, false, async () => {
      const catalog = await this.catalog(access)
      if (access.writesEnabled) {
        await this.git.drain(access.assertCurrent)
      }
      return catalog
    })
  }

  query(input: KnowledgeQuery, access: KnowledgeStoreAccess): Promise<unknown> {
    const query = knowledgeQuerySchema.parse(input)
    return this.run(access, false, async () => {
      if (query.operation === 'source_check') {
        return queryKnowledgeSource(this.mutationContext(), access.scope, query.source)
      }
      const catalog = await this.catalog(access, knowledgeQueryIncludesInactive(query))
      if (query.operation === 'attachment') {
        return readKnowledgeAttachment(this.root, access.scope, catalog, query)
      }
      if (query.operation === 'evidence_read') {
        return boundedKnowledgeResponse(
          await readKnowledgeEvidencePassage(this.root, access.scope, catalog, query)
        )
      }
      return queryKnowledgeCatalog(
        query,
        catalog,
        await this.publisher.manifest(),
        this.opened.db,
        `${this.opened.manifest.vaultId}:${access.scope.visibility === 'private' ? 'private' : access.scope.sessionId}`,
        access.writesEnabled,
        this.opened.journal.guards(access.scope)
      )
    })
  }

  memoryContext(
    input: KnowledgeMemoryContextInput,
    access: KnowledgeStoreAccess
  ): Promise<unknown> {
    const value = knowledgeMemoryContextInputSchema.parse(input)
    return this.run(access, false, async () =>
      projectKnowledgeMemoryContext(
        this.opened.db,
        await this.catalog(access),
        value,
        access,
        this.opened.journal.guards(access.scope)
      )
    )
  }

  private publishPrepared(
    requestId: string,
    operation: string,
    payload: unknown,
    expectedVaultId: string | undefined,
    access: KnowledgeStoreAccess,
    prepare: (catalog: KnowledgeCatalog, now: string) => Promise<PreparedKnowledgePublication>
  ): Promise<KnowledgePublicationReceipt> {
    return this.run(access, true, () =>
      publishKnowledgeMutation(
        this.mutationContext(),
        requestId,
        operation,
        payload,
        expectedVaultId,
        access,
        () => this.catalog(access),
        prepare
      )
    )
  }

  private mutationContext(): KnowledgeMutationContext {
    return {
      root: this.root,
      db: this.opened.db,
      journal: this.opened.journal,
      publisher: this.publisher,
      partitions: this.partitions,
      git: this.git
    }
  }

  relink(input: KnowledgeRelinkInput, access: KnowledgeStoreAccess) {
    const value = knowledgeRelinkSchema.parse(input)
    if (access.memoryFlush && !value.dryRun) {
      throw new Error('Knowledge memory flush permits only remember and save_page persistence')
    }
    return this.run(access, !value.dryRun, () =>
      relinkKnowledgeClaims(value, this.mutationContext(), access, () => this.catalog(access))
    )
  }

  recover(input: KnowledgeRecovery, access: KnowledgeStoreAccess): Promise<unknown> {
    const value = knowledgeRecoverySchema.parse(input)
    if (access.memoryFlush && value.operation === 'resume') {
      throw new Error('Knowledge memory flush permits only remember and save_page persistence')
    }
    return this.run(access, value.operation === 'resume', () =>
      recoverKnowledgeMutation(value, this.mutationContext(), access)
    )
  }

  mutate(
    input: KnowledgeMutation,
    access: KnowledgeStoreAccess
  ): Promise<KnowledgePublicationReceipt> {
    if (access.memoryFlush) {
      throw new Error('Knowledge memory flush permits only remember and save_page persistence')
    }
    return this.run(access, true, () =>
      publishKnowledgeLifecycleMutation(input, this.mutationContext(), access, () =>
        this.catalog(access)
      )
    )
  }

  savePage(
    input: KnowledgeSavePageInput,
    access: KnowledgeStoreAccess
  ): Promise<KnowledgePublicationReceipt> {
    const value = knowledgeSaveRequest(knowledgeSavePageSchema.parse(input), access)
    return this.publishPrepared(
      value.requestId,
      'save_page',
      value,
      value.expectedVaultId,
      access,
      async (catalog, now) =>
        prepareKnowledgePagePublication(
          value,
          catalog,
          access.scope,
          access.agentId,
          now,
          this.opened.journal.guards(access.scope)
        )
    )
  }

  attach(input: KnowledgeUpload, access: KnowledgeStoreAccess): Promise<unknown> {
    if (access.memoryFlush) {
      throw new Error('Knowledge memory flush permits only remember and save_page persistence')
    }
    return this.run(access, true, () =>
      attachKnowledgeChunks(input, this.mutationContext(), access, () => this.catalog(access))
    )
  }

  remember(
    input: KnowledgeRememberInput,
    access: KnowledgeStoreAccess
  ): Promise<KnowledgePublicationReceipt> {
    const value = knowledgeRememberSchema.parse(input)
    const requestId = knowledgeRememberRequestId(value, access)
    return this.publishPrepared(
      requestId,
      'remember',
      value,
      undefined,
      access,
      async (catalog, now) =>
        prepareKnowledgeRemember(
          value,
          requestId,
          catalog,
          access.scope,
          access.agentId,
          now,
          this.opened.journal.guards(access.scope)
        )
    )
  }

  close(): void {
    this.opened.db.close()
  }
}
