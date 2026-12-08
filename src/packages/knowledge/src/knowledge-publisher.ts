import { installKnowledgeUpload } from './knowledge-upload-install'
import type { KnowledgeUploadStore } from './knowledge-upload-store'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import {
  knowledgeManifestSchema,
  type KnowledgeManifest,
  type KnowledgePublication,
  type KnowledgePublicationReceipt
} from '../../../shared/knowledge/knowledge-publication'
import { sameKnowledgeScope, type KnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import { digestKnowledgeFile, readKnowledgeFile } from './knowledge-files'
import { knowledgeDigest } from './knowledge-record-codec'
import { installKnowledgeChange, KnowledgePublicationConflict } from './knowledge-publication-files'
import type { KnowledgePublicationJournal } from './knowledge-publication-journal'

const lanes = new Map<string, Promise<void>>()

function sameManifest(left: KnowledgeManifest, right: KnowledgeManifest): boolean {
  return (
    left.vaultId === right.vaultId &&
    left.generation === right.generation &&
    left.publicationId === right.publicationId
  )
}

export class KnowledgePublisher {
  constructor(
    private readonly root: string,
    private readonly journal: KnowledgePublicationJournal,
    private readonly uploads: KnowledgeUploadStore = journal.uploads
  ) {}

  async manifest(): Promise<KnowledgeManifest> {
    const bytes = await readKnowledgeFile(this.root, 'vault.json', 64 * 1024)
    return knowledgeManifestSchema.parse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    )
  }

  publish(
    plan: KnowledgePublication,
    assertCurrent: () => void,
    now: string
  ): Promise<KnowledgePublicationReceipt> {
    return runKeyedSerializedOperation(lanes, this.root, async () => {
      assertCurrent()
      const existing = this.journal.mutation(plan.requestId)
      if (existing) {
        if (
          existing.plan.payloadHash !== plan.payloadHash ||
          existing.plan.operation !== plan.operation ||
          existing.plan.agentId !== plan.agentId ||
          !sameKnowledgeScope(existing.plan.scope, plan.scope)
        ) {
          throw new Error('Knowledge request ID was already used for a different publication')
        }
        return this.finish(existing.plan, assertCurrent)
      }
      const manifestChange = plan.changes.at(-1)
      if (
        manifestChange?.path !== 'vault.json' ||
        !sameManifest(
          knowledgeManifestSchema.parse(
            JSON.parse(Buffer.from(manifestChange.bytesBase64, 'base64').toString('utf8'))
          ),
          plan.after
        )
      ) {
        throw new Error('Knowledge publication must install its new manifest last')
      }
      if (!sameManifest(await this.manifest(), plan.before)) {
        throw new Error('Knowledge vault identity changed before publication')
      }
      this.journal.assertReadable()
      this.uploads?.assertPublication(plan)
      for (const change of plan.changes) {
        if (change.blob) {
          if (!this.uploads) {
            throw new Error('Knowledge upload journal is unavailable')
          }
          try {
            await digestKnowledgeFile(this.root, change.path)
            throw new Error('Knowledge upload destination already exists')
          } catch (error) {
            if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
              throw error
            }
          }
          continue
        }
        let bytes: Buffer | null
        try {
          bytes = await readKnowledgeFile(this.root, change.path, Number.MAX_SAFE_INTEGER)
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
            throw error
          }
          bytes = null
        }
        if ((bytes === null ? null : knowledgeDigest(bytes)) !== change.beforeHash) {
          throw new Error(`Stale Knowledge write fence: ${change.path}`)
        }
      }
      assertCurrent()
      this.journal.accept(plan, now)
      return this.finish(plan, assertCurrent)
    })
  }

  resume(
    requestId: string,
    scope: KnowledgeScope,
    assertCurrent: () => void
  ): Promise<KnowledgePublicationReceipt> {
    return runKeyedSerializedOperation(lanes, this.root, async () => {
      assertCurrent()
      const mutation = this.journal.mutation(requestId)
      if (!mutation || !sameKnowledgeScope(mutation.plan.scope, scope)) {
        throw new Error('Knowledge publication is not available in this partition')
      }
      return this.finish(mutation.plan, assertCurrent)
    })
  }

  private async finish(
    plan: KnowledgePublication,
    assertCurrent: () => void
  ): Promise<KnowledgePublicationReceipt> {
    this.uploads?.assertPublication(plan)
    const mutation = this.journal.mutation(plan.requestId)
    if (!mutation || mutation.receipt.state === 'conflicted') {
      throw new Error('Conflicted Knowledge publication cannot be overwritten')
    }
    if (mutation.receipt.state === 'published') {
      assertCurrent()
      return mutation.receipt
    }
    const observed = await this.manifest()
    if (!sameManifest(observed, plan.before) && !sameManifest(observed, plan.after)) {
      throw new Error('Knowledge vault identity changed during publication; recovery required')
    }
    try {
      for (const change of plan.changes) {
        assertCurrent()
        if (change.blob) {
          if (!this.uploads) {
            throw new Error('Knowledge upload journal is unavailable')
          }
          await installKnowledgeUpload(this.root, change, this.uploads, assertCurrent)
        } else {
          await installKnowledgeChange(this.root, change)
        }
      }
    } catch (error) {
      if (error instanceof KnowledgePublicationConflict) {
        assertCurrent()
        return this.journal.conflict(plan.requestId, error.message, {
          path: error.path,
          bytes: error.displacedBytes
        })
      }
      throw error
    }
    assertCurrent()
    if (!sameManifest(await this.manifest(), plan.after)) {
      throw new Error('Knowledge vault checkpoint changed during publication')
    }
    const receipt = this.journal.acknowledge(plan.requestId)
    assertCurrent()
    return receipt
  }
}
