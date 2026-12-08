import { sameKnowledgeScope } from '../../../shared/knowledge/knowledge-record'
import {
  knowledgeUploadSchema,
  type KnowledgeUpload
} from '../../../shared/knowledge/knowledge-attachment'
import type { KnowledgeCatalog } from './knowledge-catalog'
import type {
  KnowledgeMutationContext,
  KnowledgeMutationAccess
} from './knowledge-mutation-publisher'
import { publishKnowledgeMutation } from './knowledge-mutation-publisher'
import { canonicalKnowledgeSource } from './knowledge-evidence'
import { knowledgeDigest } from './knowledge-record-codec'

export async function attachKnowledgeChunks(
  input: KnowledgeUpload,
  context: KnowledgeMutationContext,
  access: KnowledgeMutationAccess,
  readCatalog: () => Promise<KnowledgeCatalog>
): Promise<unknown> {
  const value = knowledgeUploadSchema.parse(input)
  const manifest = await context.publisher.manifest()
  if (value.expectedVaultId !== manifest.vaultId) {
    throw new Error('Knowledge upload targets a different configured vault')
  }
  const existing = context.journal.mutation(value.requestId)
  if (
    existing &&
    (existing.plan.operation !== 'attach' ||
      existing.plan.agentId !== access.agentId ||
      !sameKnowledgeScope(existing.plan.scope, access.scope))
  ) {
    throw new Error(
      'Knowledge upload request ID was reused with a different operation or authority'
    )
  }
  if (!existing) {
    context.journal.assertReadable()
    context.journal.assertCheckpoint(manifest)
  }
  const uploads = context.journal.uploads
  const row = uploads.append(value, access.agentId, access.scope, access.assertCurrent)
  if (!value.final) {
    return {
      requestId: value.requestId,
      state: 'uploading',
      nextOffset: value.offset + Buffer.byteLength(value.bytesBase64, 'base64')
    }
  }
  const blob = uploads.finalize(value.requestId, access.assertCurrent)
  const prefix =
    access.scope.visibility === 'private' ? 'private' : `conversations/${access.scope.sessionId}`
  const relative = row.path.slice(prefix.length + 1)
  const descriptor = canonicalKnowledgeSource({
    format: 'knowledge-source-v1',
    path: relative,
    sha256: blob.sha256,
    attribution: value.attribution,
    filename: value.filename,
    ...(value.mediaType ? { mediaType: value.mediaType } : {}),
    size: blob.size
  })
  const source = knowledgeDigest(descriptor)
  const receipt = await publishKnowledgeMutation(
    context,
    value.requestId,
    'attach',
    { metadata: row.metadata, sha256: blob.sha256, size: blob.size },
    value.expectedVaultId,
    access,
    readCatalog,
    async () => ({
      changes: [
        { path: row.path, beforeHash: null, beforeBytesBase64: null, bytesBase64: '', blob },
        {
          path: `${prefix}/artifacts/sources/${source}.json`,
          beforeHash: null,
          beforeBytesBase64: null,
          bytesBase64: Buffer.from(descriptor).toString('base64')
        }
      ],
      guards: []
    })
  )
  return {
    requestId: value.requestId,
    state: receipt.state,
    nextOffset: blob.size,
    git: receipt.git,
    ...(receipt.state === 'published'
      ? {
          evidence: {
            source,
            path: relative,
            sha256: blob.sha256,
            attribution: value.attribution,
            filename: value.filename,
            ...(value.mediaType ? { mediaType: value.mediaType } : {}),
            size: blob.size
          }
        }
      : {})
  }
}
