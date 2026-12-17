import type { Rollup } from 'vite'
import {
  AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES,
  ORCHESTRATION_DB_ROOT_SUFFIXES,
  DESKTOP_PROVIDER_ACCOUNTS_ROOT,
  SHARED_PROVIDER_ACCOUNTS_ROOT,
  DESKTOP_PROVIDER_ACCOUNTS_CHUNK,
  PACKED_BACKEND_PROVIDER_ACCOUNTS_CHUNK,
  PACKED_BACKEND_AGENT_SESSION_CHUNK,
  PACKED_BACKEND_ORCHESTRATION_DB_CHUNK
} from './main-chunk-classification-rules'
import {
  normalizeModulePath,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_LAZY_CHUNK_PREFIX
} from './main-chunk-entry-groups'
import { collectChunkClosure } from './main-chunk-isolation-guard'

type OutputChunk = Rollup.OutputChunk

// A single RPC can otherwise load megabytes of unrelated lazy chunks.
const ISOLATED_LAZY_CHUNKS = [
  {
    name: DESKTOP_PROVIDER_ACCOUNTS_CHUNK,
    roots: [
      DESKTOP_PROVIDER_ACCOUNTS_ROOT,
      '/src/main/providers/accounts/provider-account-catalog-warmup.ts',
      '/src/main/codex/history/backfill/desktop-codex-session-migration.ts'
    ],
    allowed: new Set([PACKED_BACKEND_PROVIDER_ACCOUNTS_CHUNK]),
    rootsName: 'PROVIDER_ACCOUNTS_ROOT_SUFFIXES',
    why: 'Keep desktop migration out of the plain Node backend.'
  },
  {
    name: PACKED_BACKEND_PROVIDER_ACCOUNTS_CHUNK,
    roots: [
      SHARED_PROVIDER_ACCOUNTS_ROOT,
      '/src/main/rate-limits/service/rate-limit-service.ts',
      '/src/main/codex-accounts/runtime-home-service.ts',
      '/src/main/codex-accounts/service.ts',
      '/src/main/claude-accounts/service.ts',
      '/src/main/claude-accounts/runtime-auth-service.ts'
    ],
    rootsName: 'PROVIDER_ACCOUNTS_ROOT_SUFFIXES',
    why: 'Keep account polling independent of other lazy domains.'
  },
  {
    name: PACKED_BACKEND_AGENT_SESSION_CHUNK,
    roots: AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES,
    rootsName: 'AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES',
    why: 'Keep boot agentSession RPCs isolated.'
  },
  {
    name: PACKED_BACKEND_ORCHESTRATION_DB_CHUNK,
    roots: ORCHESTRATION_DB_ROOT_SUFFIXES,
    rootsName: 'ORCHESTRATION_DB_ROOT_SUFFIXES',
    why: 'A profile with an orchestration database loads only the database class graph.'
  },
  {
    name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}terminal-rpc`,
    roots: [
      '/src/main/runtime/rpc/methods/terminal/terminal.ts',
      '/src/main/runtime/terminal/query/runtime-terminal-list.ts'
    ],
    rootsName: 'the terminal-rpc rule in MAIN_LAZY_DOMAIN_RULES',
    allowed: new Set([
      PACKED_BACKEND_AGENT_SESSION_CHUNK,
      `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}terminal-queries`
    ]),
    why: 'Keep terminal.list independent of unrelated feature code.'
  }
] as const

export function assertIsolatedLazyChunks(
  allMainChunks: readonly OutputChunk[],
  byFileName: Map<string, OutputChunk>
): void {
  for (const isolated of ISOLATED_LAZY_CHUNKS) {
    const chunk = allMainChunks.find(({ name }) => name === isolated.name)
    if (!chunk) {
      throw new Error(
        `[main-chunk-budget-guard] missing "${isolated.name}"; ` +
          `update ${isolated.rootsName} if its roots moved.`
      )
    }
    const normalizedIds = Object.keys(chunk.modules).map(normalizeModulePath)
    const missingRoots = isolated.roots.filter(
      (suffix) => !normalizedIds.some((id) => id.endsWith(suffix))
    )
    if (missingRoots.length > 0) {
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.fileName}" is missing root(s) ` +
          `${missingRoots.join(', ')}; update ${isolated.rootsName} if they moved.`
      )
    }
    const leaked = collectChunkClosure(chunk, byFileName, false).filter(
      (dep) =>
        dep !== chunk &&
        !('allowed' in isolated && isolated.allowed.has(dep.name)) &&
        (dep.name.startsWith(PACKED_BACKEND_LAZY_CHUNK_PREFIX) ||
          dep.name.startsWith(PACKED_LAZY_CHUNK_PREFIX))
    )
    if (leaked.length > 0) {
      throw new Error(
        `[main-chunk-budget-guard] "${chunk.fileName}" statically requires lazy chunk(s) ` +
          `${leaked.map((dep) => dep.fileName).join(', ')}. ${isolated.why}`
      )
    }
  }
}
