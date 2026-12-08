import { knowledgeRecordEvidence } from './knowledge-annotations'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  knowledgeScopeSchema,
  sameKnowledgeScope,
  type KnowledgeDiagnostic,
  type KnowledgeEvidence,
  type KnowledgeRecord,
  type KnowledgeScope
} from '../../../shared/knowledge/knowledge-record'
import { readKnowledgeFile } from './knowledge-files'
import { decodeKnowledgeRecord, KNOWLEDGE_RECORD_MAX_BYTES } from './knowledge-record-codec'
import { resolveKnowledgeEvidence } from './knowledge-evidence'
import {
  defaultKnowledgeOntologySource,
  parseKnowledgeOntology,
  resolveKnowledgeOntology
} from './knowledge-ontology'
import type {
  KnowledgeOntology,
  KnowledgeOntologySource
} from '../../../shared/knowledge/knowledge-ontology'

type Tree = { records: string[]; stamps: Map<string, string> }

async function scanTree(root: string): Promise<Tree> {
  const records: string[] = []
  const stamps = new Map<string, string>()
  let visited = 0
  const visit = async (relative: string, depth: number): Promise<void> => {
    if (depth > 8 || ++visited > 100_000) {
      throw new Error('Knowledge partition exceeds its scan limits')
    }
    const path = relative ? join(root, relative) : root
    const info = await lstat(path, { bigint: true })
    if (
      info.isSymbolicLink() ||
      (!info.isFile() && !info.isDirectory()) ||
      (info.isFile() && info.nlink !== 1n)
    ) {
      throw new Error('Knowledge partition contains an unsafe filesystem entry')
    }
    stamps.set(relative, [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':'))
    if (info.isDirectory()) {
      if ((await realpath(path)) !== path) {
        throw new Error('Knowledge partition contains a linked directory')
      }
      for (const name of (await readdir(path)).sort()) {
        if (/[\\\0:]/.test(name)) {
          throw new Error('Knowledge partition contains an unsafe entry name')
        }
        await visit(relative ? `${relative}/${name}` : name, depth + 1)
      }
    } else if (relative.endsWith('.md') && !relative.startsWith('artifacts/')) {
      records.push(relative)
    }
  }
  await visit('', 0)
  return { records, stamps }
}

export type KnowledgeParsedCatalog = {
  records: KnowledgeRecord[]
  diagnostics: KnowledgeDiagnostic[]
  duplicateIds: Set<string>
  invalidEvidenceIds: Set<string>
  evidence: Map<string, KnowledgeEvidence[]>
  ontology: KnowledgeOntology | null
  ontologySources: KnowledgeOntologySource[]
}

export async function scanKnowledgePartition(
  vaultRoot: string,
  scope: KnowledgeScope
): Promise<KnowledgeParsedCatalog> {
  const selected = knowledgeScopeSchema.parse(scope)
  const relative =
    selected.visibility === 'private' ? 'private' : `conversations/${selected.sessionId}`
  const root = join(resolve(vaultRoot), relative)
  // Validate every partition ancestor, including conversations/, before traversal.
  let ancestor = resolve(vaultRoot)
  for (const segment of ['', ...relative.split('/')]) {
    if (segment) {
      ancestor = join(ancestor, segment)
    }
    const info = await lstat(ancestor)
    if (!info.isDirectory() || info.isSymbolicLink() || (await realpath(ancestor)) !== ancestor) {
      throw new Error('Knowledge partition is not a real directory')
    }
  }
  const before = await scanTree(root)
  const records: KnowledgeRecord[] = []
  const diagnostics: KnowledgeDiagnostic[] = []
  const invalidEvidenceIds = new Set<string>()
  const evidence = new Map<string, KnowledgeEvidence[]>()
  const ontologySources = [defaultKnowledgeOntologySource()]
  if (selected.visibility === 'private') {
    for (const path of before.stamps.keys()) {
      if (path === 'ontology.yaml' || (path.startsWith('ontologies/') && /\.ya?ml$/.test(path))) {
        const bytes = await readKnowledgeFile(root, path, 64 * 1024)
        ontologySources.push(
          parseKnowledgeOntology(
            path,
            new TextDecoder('utf-8', { fatal: true }).decode(bytes),
            diagnostics
          )
        )
      }
    }
  }
  const ontology = resolveKnowledgeOntology(ontologySources, diagnostics)
  for (const path of before.records) {
    // I/O failures are incomplete scans, not malformed-record diagnostics.
    const bytes = await readKnowledgeFile(root, path, KNOWLEDGE_RECORD_MAX_BYTES)
    let record: KnowledgeRecord
    try {
      record = decodeKnowledgeRecord(path, bytes)
    } catch (error) {
      diagnostics.push({
        path,
        code: 'invalid-envelope',
        message: error instanceof Error ? error.message : String(error)
      })
      continue
    }
    if (!sameKnowledgeScope(record.metadata.scope, selected)) {
      diagnostics.push({
        path,
        code: 'scope-mismatch',
        message: 'Record scope does not match the selected partition'
      })
      continue
    }
    records.push(record)
    const citations = record.metadata.evidence ?? []
    if (record.metadata.kind !== 'page' && citations.length === 0) {
      invalidEvidenceIds.add(record.metadata.id)
      diagnostics.push({
        path,
        code: 'missing-evidence',
        message: 'Claims and relationships require retained evidence'
      })
    }
    const resolved: KnowledgeEvidence[] = []
    for (const citation of knowledgeRecordEvidence(record.metadata)) {
      try {
        resolved.push(await resolveKnowledgeEvidence(root, citation))
      } catch (error) {
        invalidEvidenceIds.add(record.metadata.id)
        diagnostics.push({
          path,
          code: 'invalid-evidence',
          message: error instanceof Error ? error.message : String(error)
        })
      }
    }
    evidence.set(path, resolved)
  }
  const after = await scanTree(root)
  if (
    before.stamps.size !== after.stamps.size ||
    [...before.stamps].some(([path, stamp]) => after.stamps.get(path) !== stamp)
  ) {
    throw new Error('Knowledge partition changed during scan; retry the query')
  }
  const seen = new Set<string>()
  const duplicateIds = new Set<string>()
  for (const record of records) {
    if (seen.has(record.metadata.id)) {
      duplicateIds.add(record.metadata.id)
    }
    seen.add(record.metadata.id)
  }
  for (const record of records.filter((item) => duplicateIds.has(item.metadata.id))) {
    diagnostics.push({
      path: record.path,
      code: 'duplicate-id',
      message: `Duplicate record identity: ${record.metadata.id}`
    })
  }
  return {
    records,
    diagnostics,
    duplicateIds,
    invalidEvidenceIds,
    evidence,
    ontology,
    ontologySources
  }
}
