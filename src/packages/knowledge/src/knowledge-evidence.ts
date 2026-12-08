import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { z } from 'zod'
import type { KnowledgeEvidence } from '../../../shared/knowledge/knowledge-record'
import { digestKnowledgeFile, readKnowledgeFile } from './knowledge-files'
import { knowledgeDigest } from './knowledge-record-codec'

const descriptorSchema = lazyZodSchema(() =>
  z.strictObject({
    format: z.literal('knowledge-source-v1'),
    path: z.string().min(1).max(500),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    attribution: z.string().max(1000).optional(),
    filename: z.string().max(200).optional(),
    mediaType: z.string().max(200).optional(),
    size: z.number().int().nonnegative().optional()
  })
)

export type KnowledgeSourceDescriptor = z.infer<typeof descriptorSchema>

export function canonicalKnowledgeSource(descriptor: KnowledgeSourceDescriptor): string {
  return `${JSON.stringify(Object.fromEntries(Object.entries(descriptor).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))}\n`
}

export async function resolveKnowledgeEvidence(
  root: string,
  citation: KnowledgeEvidence,
  retained: ReadonlyMap<string, Uint8Array> = new Map()
): Promise<KnowledgeEvidence & { path: string; sha256: string }> {
  let path = citation.path
  let sha256 = citation.sha256
  let attribution = citation.attribution
  let details: Record<string, unknown> = {}
  if (citation.source) {
    const descriptorPath = `artifacts/sources/${citation.source}.json`
    const bytes =
      retained.get(descriptorPath) ?? (await readKnowledgeFile(root, descriptorPath, 8192))
    if (bytes.byteLength > 8192) {
      throw new Error('Knowledge source descriptor exceeds its byte limit')
    }
    if (knowledgeDigest(bytes) !== citation.source) {
      throw new Error('Knowledge source descriptor hash mismatch')
    }
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const descriptor = descriptorSchema.parse(JSON.parse(raw))
    if (
      canonicalKnowledgeSource(descriptor) !== raw ||
      (path !== undefined && path !== descriptor.path) ||
      (sha256 !== undefined && sha256 !== descriptor.sha256)
    ) {
      throw new Error('Knowledge citation does not match its source descriptor')
    }
    details = Object.fromEntries(
      (['filename', 'mediaType', 'size'] as const).flatMap((key) => {
        const value = descriptor[key]
        return value === undefined ? [] : [[key, value]]
      })
    )
    path = descriptor.path
    sha256 = descriptor.sha256
    attribution ??= descriptor.attribution
  }
  if (!path || !sha256 || !path.startsWith('artifacts/') || path.startsWith('artifacts/sources/')) {
    throw new Error('Knowledge evidence must reference a retained artifact')
  }
  const artifact = retained.get(path)
  const hash = artifact ? knowledgeDigest(artifact) : (await digestKnowledgeFile(root, path)).hash
  if (hash !== sha256) {
    throw new Error('Knowledge evidence hash mismatch')
  }
  return {
    ...details,
    ...citation,
    path,
    sha256,
    ...(attribution === undefined ? {} : { attribution })
  }
}
