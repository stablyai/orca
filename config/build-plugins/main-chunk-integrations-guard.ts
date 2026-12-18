import type { Rollup } from 'vite'
import { PACKED_BACKEND_AGENT_SESSION_CHUNK } from './main-chunk-classification-rules'
import {
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_LAZY_CHUNK_PREFIX,
  UNPACKED_CHUNK_PREFIX
} from './main-chunk-entry-groups'
import { collectChunkClosure } from './main-chunk-isolation-guard'

type OutputChunk = Rollup.OutputChunk

const INTEGRATIONS_CHUNK = `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}integrations`
const FORBIDDEN_UNPACKED_CHUNKS = new Set([
  `${UNPACKED_CHUNK_PREFIX}cli`,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`
])

// GitHub/GitLab PR refresh loads this chunk at boot on any repo with a forge remote.
export function assertIntegrationsChunkIsolated(
  allMainChunks: readonly OutputChunk[],
  byFileName: Map<string, OutputChunk>
): void {
  const chunk = allMainChunks.find(({ name }) => name === INTEGRATIONS_CHUNK)
  if (!chunk) {
    return
  }
  const leaked = collectChunkClosure(chunk, byFileName, false).filter(
    (dep) =>
      dep !== chunk &&
      (FORBIDDEN_UNPACKED_CHUNKS.has(dep.name) ||
        ((dep.name.startsWith(PACKED_BACKEND_LAZY_CHUNK_PREFIX) ||
          dep.name.startsWith(PACKED_LAZY_CHUNK_PREFIX)) &&
          dep.name !== PACKED_BACKEND_AGENT_SESSION_CHUNK))
  )
  if (leaked.length > 0) {
    throw new Error(
      `[main-chunk-budget-guard] "${chunk.fileName}" statically requires ` +
        `${leaked.map((dep) => dep.fileName).join(', ')}. Move the shared module out of that chunk.`
    )
  }
}
