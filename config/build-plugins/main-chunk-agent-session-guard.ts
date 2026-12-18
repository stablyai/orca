import type { Rollup } from 'vite'
import {
  AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES,
  PACKED_BACKEND_AGENT_SESSION_CHUNK
} from './main-chunk-classification-rules'
import {
  normalizeModulePath,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_LAZY_CHUNK_PREFIX
} from './main-chunk-entry-groups'
import { collectChunkClosure } from './main-chunk-isolation-guard'

type OutputChunk = Rollup.OutputChunk

// The renderer calls these RPCs at boot; reaching any other lazy chunk loads megabytes with them.
export function assertAgentSessionChunkIsolated(
  allMainChunks: readonly OutputChunk[],
  byFileName: Map<string, OutputChunk>
): void {
  const chunk = allMainChunks.find(({ name }) => name === PACKED_BACKEND_AGENT_SESSION_CHUNK)
  if (!chunk) {
    throw new Error(
      `[main-chunk-budget-guard] missing "${PACKED_BACKEND_AGENT_SESSION_CHUNK}"; ` +
        `update AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES if its handlers moved.`
    )
  }
  const normalizedIds = Object.keys(chunk.modules).map(normalizeModulePath)
  const missingRoots = AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES.filter(
    (suffix) => !normalizedIds.some((id) => id.endsWith(suffix))
  )
  if (missingRoots.length > 0) {
    throw new Error(
      `[main-chunk-budget-guard] "${chunk.fileName}" is missing startup RPC root(s) ` +
        `${missingRoots.join(', ')}; update AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES if they moved.`
    )
  }
  const leaked = collectChunkClosure(chunk, byFileName, false).filter(
    (dep) =>
      dep !== chunk &&
      (dep.name.startsWith(PACKED_BACKEND_LAZY_CHUNK_PREFIX) ||
        dep.name.startsWith(PACKED_LAZY_CHUNK_PREFIX))
  )
  if (leaked.length > 0) {
    throw new Error(
      `[main-chunk-budget-guard] "${chunk.fileName}" statically requires lazy chunk(s) ` +
        `${leaked.map((dep) => dep.fileName).join(', ')}. Keep boot agentSession RPCs isolated.`
    )
  }
}
