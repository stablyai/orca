import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import {
  knowledgeRelinkSchema,
  type KnowledgeRelinkInput,
  type KnowledgeRelinkItem,
  type KnowledgeRelinkResult
} from '../../../shared/knowledge/knowledge-relink'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { validateKnowledgeCatalog } from './knowledge-catalog'
import {
  checkpointKnowledgeMutation,
  publishKnowledgeMutation,
  type KnowledgeMutationContext,
  type KnowledgeMutationAccess
} from './knowledge-mutation-publisher'
import { knowledgePublicationId } from './knowledge-publication-request'
import { decodeKnowledgeRecord, knowledgeDigest } from './knowledge-record-codec'
import { prepareKnowledgeAnnotation } from './knowledge-annotate'
import {
  knowledgeHintedSubjects,
  knowledgeEntityPages,
  knowledgeRememberSubjects
} from './knowledge-subjects'

const relinkCursor = lazyZodSchema(() =>
  z.strictObject({ partition: z.string(), after: z.string().min(1).max(200) })
)

function subjectFor(
  claim: KnowledgeRecord,
  pages: KnowledgeRecord[]
): Pick<KnowledgeRelinkItem, 'subject' | 'via'> & { ambiguous: boolean } {
  const page = pages.find((candidate) => candidate.metadata.id === claim.metadata.source_page)
  if (page) {
    return { subject: page.metadata.id, via: 'page', ambiguous: false }
  }
  const hint = claim.metadata.subject_hint
  const matches = knowledgeRememberSubjects(pages, {
    text: claim.body,
    about: hint,
    infer_subject: true
  })
  return matches.length === 1
    ? {
        subject: matches[0]!.metadata.id,
        via: knowledgeHintedSubjects(pages, hint).length === 1 ? 'hint' : 'mention',
        ambiguous: false
      }
    : { ambiguous: matches.length > 1 }
}

function hasRememberedExcerpt(
  claim: KnowledgeRecord,
  catalog: KnowledgeCatalog,
  context: KnowledgeMutationContext,
  scope: string
): boolean {
  return (catalog.evidence.get(claim.path) ?? []).some((citation) => {
    const requestId = /^artifacts\/([0-9a-f-]{36})\/excerpt\.txt$/i.exec(citation.path ?? '')?.[1]
    if (!requestId) {
      return false
    }
    const publication = context.journal.mutation(requestId)
    return Boolean(
      publication?.plan.operation === 'remember' &&
      publication.receipt.state === 'published' &&
      publication.plan.changes.some(
        (change) =>
          change.path === `${scope}/${citation.path}` &&
          knowledgeDigest(Buffer.from(change.bytesBase64, 'base64')) === citation.sha256
      )
    )
  })
}

export async function relinkKnowledgeClaims(
  value: KnowledgeRelinkInput,
  context: KnowledgeMutationContext,
  access: KnowledgeMutationAccess,
  readCatalog: () => Promise<KnowledgeCatalog>
): Promise<KnowledgeRelinkResult> {
  const input = knowledgeRelinkSchema.parse(value)
  const scope =
    access.scope.visibility === 'private' ? 'private' : `conversations/${access.scope.sessionId}`
  const manifest = await context.publisher.manifest()
  const partition = knowledgeDigest(
    JSON.stringify(['knowledge-relink-v1', manifest.vaultId, scope, input.dryRun])
  )
  const cursor = input.cursor
    ? relinkCursor.parse(JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8')))
    : null
  if (cursor && cursor.partition !== partition) {
    throw new Error('Knowledge relink cursor belongs to a different partition or mode')
  }
  let resumed = 0
  if (!input.dryRun) {
    const pending = context.db
      .prepare(
        "SELECT request_id FROM publications WHERE scope=? AND operation='relink' AND state='pending'"
      )
      .all(scope)
    for (const row of pending) {
      await checkpointKnowledgeMutation(
        context,
        await context.publisher.resume(String(row.request_id), access.scope, access.assertCurrent),
        access
      )
      resumed++
    }
  }
  let catalog = await readCatalog()
  if (!catalog.ontology) {
    throw new Error('Knowledge ontology is unavailable; relink did not run')
  }
  const pages = knowledgeEntityPages(catalog)
  const candidates = catalog.current
    .filter(
      (record) =>
        record.metadata.kind === 'claim' &&
        !record.metadata.entities?.length &&
        (!cursor || record.metadata.id > cursor.after) &&
        hasRememberedExcerpt(record, catalog, context, scope)
    )
    .sort((a, b) => (a.metadata.id < b.metadata.id ? -1 : a.metadata.id > b.metadata.id ? 1 : 0))
  const selected = candidates.slice(0, input.limit)
  const result: KnowledgeRelinkResult = {
    dryRun: input.dryRun,
    resumed,
    visited: selected.length,
    linked: 0,
    wouldLink: 0,
    ambiguous: 0,
    noSubject: 0,
    items: [],
    itemsTruncated: selected.length > 20,
    nextCursor:
      candidates.length > selected.length
        ? Buffer.from(JSON.stringify({ partition, after: selected.at(-1)!.metadata.id })).toString(
            'base64url'
          )
        : null
  }
  for (const claim of selected) {
    access.assertCurrent()
    const match = subjectFor(claim, pages)
    const item: KnowledgeRelinkItem = {
      id: claim.metadata.id,
      state: match.ambiguous ? 'ambiguous' : 'no_subject'
    }
    if (!match.subject) {
      if (match.ambiguous) {
        result.ambiguous++
      } else {
        result.noSubject++
      }
    } else {
      item.subject = match.subject
      item.via = match.via
      item.state = input.dryRun ? 'would_link' : 'linked'
      if (input.dryRun) {
        result.wouldLink++
      } else {
        const requestId = knowledgePublicationId(
          JSON.stringify([
            'knowledge-relink',
            scope,
            claim.metadata.id,
            claim.metadata.revision,
            match.subject
          ])
        )
        const mutation = {
          operation: 'annotate' as const,
          requestId,
          expectedVaultId: manifest.vaultId,
          expectedOntologyFingerprint: catalog.ontology!.fingerprint,
          id: claim.metadata.id,
          expectedRevision: claim.metadata.revision,
          expectedHash: claim.hash,
          entities: [match.subject],
          reason: `Zero-model relink (${match.via})`
        }
        const receipt = await publishKnowledgeMutation(
          context,
          requestId,
          'relink',
          mutation,
          manifest.vaultId,
          access,
          async () => catalog,
          async (current, now) =>
            prepareKnowledgeAnnotation(
              mutation,
              current,
              access.scope,
              access.agentId,
              now,
              context.journal.guards(access.scope)
            )
        )
        if (receipt.state !== 'published') {
          throw new Error('Knowledge relink publication did not complete; inspect its receipt')
        }
        const plan = context.journal.mutation(requestId)!.plan
        const changed = plan.changes.find((change) => change.path === `${scope}/${claim.path}`)!
        const record = decodeKnowledgeRecord(claim.path, Buffer.from(changed.bytesBase64, 'base64'))
        catalog = validateKnowledgeCatalog(
          {
            ...catalog,
            records: catalog.records.map((prior) => (prior.path === record.path ? record : prior))
          },
          Date.now(),
          context.journal.guards(access.scope)
        )
        item.requestId = requestId
        result.linked++
      }
    }
    if (result.items.length < 20) {
      result.items.push(item)
    }
  }
  if (!input.dryRun) {
    await context.git.drain(access.assertCurrent)
  }
  return result
}
