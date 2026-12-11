import type { Rollup } from 'vite'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'

// Explicit non-CLI entries unpacked in config/electron-builder.config.cjs.
export const UNPACKED_MAIN_WORKER_ENTRY_NAMES = [
  'daemon-entry',
  'daemon-relay-entry',
  'session-scanner-service-entry',
  'wsl-transcript-fs-process-entry',
  'foreign-sqlite-reader-entry',
  'agent-identity-worker-entry',
  'bots-db-worker-entry',
  'orchestration-reader-entry',
  'session-search-worker-entry',
  'journal-sql-worker-entry',
  'journal-sql-reader-entry',
  'plugin-host-entry',
  'browser-extension-native-host-supervisor-entry',
  'computer-sidecar',
  'parcel-watcher-process-entry',
  'orcad/orcad-local-serve-selection-entry'
] as const

export const UNPACKED_MAIN_ENTRY_NAMES = [
  ...UNPACKED_MAIN_WORKER_ENTRY_NAMES,
  ...CLI_MAIN_ENTRY_NAMES
] as const

// Tiny pure-Node worker and hot CLI entries kept in a minimal core chunk so neither
// short-lived workers nor ordinary CLI connections load large CLI/daemon startup bundles.
export const LIGHTWEIGHT_CORE_ENTRY_NAMES = [
  'command-path-directory-worker-entry',
  'daemon/endpoint/publication/daemon-socket-endpoint-path',
  'backend/node-service-environment',
  'worker-threads/worker-send-ledger',
  'worker-threads/worker-thread-entry-path',
  'worker-threads/worker-thread-spawn',
  'utility-worker-host-entry'
] as const

export const LIGHTWEIGHT_WORKER_ENTRY_NAMES = [
  ...LIGHTWEIGHT_CORE_ENTRY_NAMES,
  'warp-theme-parser-worker',
  'port-scan-command-worker-entry',
  'workspace-space-scan-worker-entry',
  'worktree-stat-worker-entry',
  'worker-thread-child-process-entry',
  'cdp-screenshot-stitch-worker-entry'
] as const

export const WATCHDOG_WORKER_ENTRY_NAMES = ['main-thread-hang-watchdog-entry'] as const
// The dictation worker reaches only a few KB of speech helpers it shares with main; its own bucket
// keeps it from loading the ~1 MB codex/profile-state/scanner closure behind packed-worker-zodfree.
export const STT_WORKER_ENTRY_NAMES = ['stt-worker'] as const

// Isolate session-scanner and session-search workers from mega CLI/daemon/worker startup bundles
// so each V8 isolate loads only transcript/search code instead of ~4.5 MB of unrelated modules.
export const SESSION_SCANNER_WORKER_ENTRY_NAMES = [
  'session-scanner-service-entry',
  'session-search-worker-entry'
] as const

// Isolate Zod-free unpacked/packed workers from mega CLI/daemon/worker startup bundles
// so each V8 isolate stays small instead of loading ~4.5 MB of unrelated modules (~35 MB V8 heap).
export const ZOD_FREE_WORKER_ENTRY_NAMES = [
  'agent-identity-worker-entry',
  'orchestration-reader-entry',
  'worktree-catalog-worker-entry',
  'profile-state-writer-worker-entry',
  'codex-project-trust-worker-entry',
  'codex-history-disk-usage-worker-entry',
  'codex-rollout-history-references-worker-entry',
  'computer-sidecar',
  'github-cache-writer-worker-entry',
  'parcel-watcher-process-entry',
  'wsl-transcript-fs-process-entry',
  'stt-worker'
] as const

// Small Zod-using workers isolated from journal/markdown/CLI/daemon startup bundles.
export const ZOD_LIGHT_WORKER_ENTRY_NAMES = [
  'runtime-environment-store-worker-entry',
  'bots-db-worker-entry',
  'foreign-sqlite-reader-entry'
] as const

export const PACKED_LAZY_CHUNK_PREFIX = 'main-lazy-'
export const PACKED_BACKEND_LAZY_CHUNK_PREFIX = 'packed-backend-lazy-'

export const BACKEND_LAZY_DOMAIN_RULES: readonly { chunk: string; pattern: RegExp }[] = [
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}agents`,
    pattern:
      /\/src\/(?:main|shared)\/(?:native-chat|claude|claude-accounts|codex|codex-accounts|antigravity|copilot|cursor|droid|grok|hermes|opencode|pi|acp|agent-session|agent-accounts|agent-hooks|agent-launch|agent-status)\//
  },
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}bots`,
    pattern: /\/src\/(?:main|shared)\/(?:bots|automations|orchestration|runtime\/orchestration)\//
  },
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}integrations`,
    pattern:
      /\/src\/(?:main|shared)\/(?:linear|jira|github|gitlab|google|slack|mcp-servers|connectors|posthog)\//
  },
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}plugins-vault`,
    pattern:
      /\/src\/(?:main|shared)\/(?:plugins|skills|ai-vault|ai-vault-search|usage|speech|rate-limits)\//
  },
  {
    chunk: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}remote-workspace`,
    pattern:
      /\/src\/(?:main|shared)\/(?:ssh|wsl|orcad|managed-server|remote-runtime|mobile|ports|serve|ipc|git|filesystem|workspaces|worktree|worktrees|source-control|repos|projects|persistence)\//
  }
]

export const MAIN_LAZY_DOMAIN_RULES: readonly { chunk: string; pattern: RegExp }[] = [
  { chunk: `${PACKED_LAZY_CHUNK_PREFIX}pdf`, pattern: /\/node_modules\/pdfjs-dist\// },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}agents`,
    pattern:
      /\/src\/(?:main|shared)\/(?:native-chat|claude|claude-accounts|codex|antigravity|copilot|cursor|droid|grok|hermes|opencode|pi|agent-session|agent-accounts|agent-hooks|agent-launch|agent-status)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}bots`,
    pattern: /\/src\/(?:main|shared)\/(?:bots|automations|orchestration|runtime\/orchestration)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}integrations`,
    pattern:
      /\/src\/(?:main|shared)\/(?:linear|jira|github|gitlab|google|slack|mcp-servers|connectors)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}browser`,
    pattern: /\/src\/(?:main|shared)\/(?:browser|computer)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}plugins`,
    pattern: /\/src\/(?:main|shared)\/(?:plugins|skills)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}vault-usage`,
    pattern: /\/src\/(?:main|shared)\/(?:ai-vault|ai-vault-search|usage|speech|rate-limits)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}remote`,
    pattern:
      /\/src\/(?:main|shared)\/(?:ssh|wsl|orcad|managed-server|remote-runtime|mobile|ports|serve)\//
  },
  {
    chunk: `${PACKED_LAZY_CHUNK_PREFIX}workspace`,
    pattern:
      /\/src\/(?:main|shared)\/(?:ipc|git|filesystem|workspaces|worktree|worktrees|source-control|repos|projects)\//
  }
]

export const UNPACKED_CHUNK_PREFIX = 'node-'

// Priority-ordered downward-closed chunk tiers so Rolldown's default recursive dependency
// inclusion preserves every isolation boundary alongside preserveEntrySignatures: 'exports-only'.
export const MAIN_CHUNK_TIERS: readonly { name: string; priority: number }[] = [
  { name: `${UNPACKED_CHUNK_PREFIX}worker-core`, priority: 68 },
  { name: `${UNPACKED_CHUNK_PREFIX}zod`, priority: 67 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-daemon`, priority: 66 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-watchdog`, priority: 65 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-shared`, priority: 64 },
  { name: `${UNPACKED_CHUNK_PREFIX}scanner-startup`, priority: 63 },
  { name: `${UNPACKED_CHUNK_PREFIX}session-scanner`, priority: 62 },
  { name: `${UNPACKED_CHUNK_PREFIX}worker-zodfree`, priority: 61 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-zod-light`, priority: 60.8 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-zod-light`, priority: 60.7 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`, priority: 60.6 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-light`, priority: 60.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-zod-isolated`, priority: 60.2 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon-startup`, priority: 60 },
  { name: `${UNPACKED_CHUNK_PREFIX}daemon`, priority: 55 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-zod-shared`, priority: 54.8 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-startup`, priority: 53.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod`, priority: 53 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`, priority: 52.5 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli-startup`, priority: 50 },
  { name: `${UNPACKED_CHUNK_PREFIX}cli`, priority: 45 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers-startup`, priority: 40 },
  { name: `${UNPACKED_CHUNK_PREFIX}workers`, priority: 35 },
  { name: 'packed-worker-light', priority: 32 },
  { name: 'packed-worker-watchdog', priority: 31.5 },
  { name: 'packed-worker-stt', priority: 31.2 },
  { name: 'packed-worker-zodfree', priority: 31 },
  { name: 'packed-workers-pdf', priority: 30 },
  { name: 'packed-workers-startup', priority: 28 },
  { name: 'packed-workers', priority: 25 },
  { name: 'packed-backend-bootstrap', priority: 24.6 },
  { name: 'packed-backend-usage', priority: 24.4 },
  { name: 'packed-backend-startup', priority: 24 },
  { name: 'packed-backend', priority: 23 },
  ...BACKEND_LAZY_DOMAIN_RULES.map((rule, index) => ({
    name: rule.chunk,
    priority: 22.9 - index * 0.1
  })),
  { name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}misc`, priority: 22.1 },
  { name: 'main-startup', priority: 20 },
  ...MAIN_LAZY_DOMAIN_RULES.map((rule, index) => ({
    name: rule.chunk,
    priority: 19 - index
  })),
  { name: `${PACKED_LAZY_CHUNK_PREFIX}misc`, priority: 5 }
]

// Larger Zod-using SQLite workers isolated from CLI/daemon startup bundles while sharing `node-zod`.
export const ZOD_ISOLATED_WORKER_ENTRY_NAMES = [
  'journal-sql-worker-entry',
  'journal-sql-reader-entry'
] as const

export type ModuleInfoLookup = (id: string) => Rollup.ModuleInfo | null

export function collectReachableModules(
  startIds: Iterable<string>,
  getModuleInfo: ModuleInfoLookup,
  includeDynamic: boolean
): Set<string> {
  const visited = new Set<string>()
  const stack = [...startIds]
  while (stack.length > 0) {
    const id = stack.pop()!
    const info = visited.has(id) ? null : getModuleInfo(id)
    if (!info) {
      continue
    }
    visited.add(id)
    const deps = includeDynamic
      ? [...info.importedIds, ...info.dynamicallyImportedIds]
      : info.importedIds
    for (const dep of deps) {
      if (!visited.has(dep)) {
        stack.push(dep)
      }
    }
  }
  return visited
}

export function normalizeModulePath(id: string): string {
  return id.replaceAll('\\', '/')
}

export function classifyBackendLazyChunk(id: string): string {
  const normalized = normalizeModulePath(id)
  for (const rule of BACKEND_LAZY_DOMAIN_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.chunk
    }
  }
  return `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}misc`
}

export function classifyMainLazyChunk(id: string): string {
  const normalized = normalizeModulePath(id)
  for (const rule of MAIN_LAZY_DOMAIN_RULES) {
    if (rule.pattern.test(normalized)) {
      return rule.chunk
    }
  }
  return `${PACKED_LAZY_CHUNK_PREFIX}misc`
}
