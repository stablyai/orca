import type { Rollup } from 'vite'
import {
  AGENT_SESSION_STARTUP_RPC_ROOT_SUFFIXES,
  ORCHESTRATION_DB_ROOT_SUFFIXES,
  PACKED_BACKEND_AGENT_SESSION_CHUNK,
  PACKED_BACKEND_ORCHESTRATION_DB_CHUNK,
  RENDERER_RECOVERY_ROOT_SUFFIXES
} from './main-chunk-classification-rules'
import {
  normalizeModulePath,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_LAZY_CHUNK_PREFIX
} from './main-chunk-entry-groups'
import { collectChunkClosure } from './main-chunk-isolation-guard'

type OutputChunk = Rollup.OutputChunk

const ISOLATED_LAZY_CHUNKS = [
  {
    name: `${PACKED_LAZY_CHUNK_PREFIX}renderer-recovery`,
    roots: RENDERER_RECOVERY_ROOT_SUFFIXES,
    rootsName: 'RENDERER_RECOVERY_ROOT_SUFFIXES',
    allowed: new Set([
      `${PACKED_LAZY_CHUNK_PREFIX}backend-ready`,
      'packed-backend-startup',
      'electron'
    ]),
    rootsOnly: true,
    why: 'A missing helper in an unrelated chunk must not block renderer recovery.'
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
    name: 'packed-backend-deferred',
    roots: [
      '/src/main/runtime/mobile-cloud-relay/desktop-relay-service.ts',
      '/src/main/runtime/rpc/methods/host-management/host-capabilities.ts',
      '/src/main/runtime/rpc/methods/host-management/stats.ts'
    ],
    rootsName: 'DESKTOP_DEFERRED_STARTUP_ROOT_SUFFIXES',
    why: 'Every launch loads the relay service; Windows adds the shell checks and Settings the stats. From packed-backend-lazy-misc, each would load most lazy domains.'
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
  },
  {
    name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}chat-startup`,
    roots: [
      '/src/main/runtime/agent-session/installation/structured-agent-session-journal-open.ts',
      '/src/main/runtime/agent-session/records/agent-session-record-store.ts',
      '/src/main/runtime/agent-session/records/agent-session-record-forgets.ts'
    ],
    rootsName: 'the chat-startup rule in MAIN_LAZY_DOMAIN_RULES',
    why: 'Opening the saved chat journal must not load unrelated lazy domains.'
  },
  {
    name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}workspace-catalog`,
    roots: [
      '/src/main/ipc/repos/repo-creation-handlers.ts',
      '/src/main/ipc/repos/repo-update-handler.ts',
      '/src/main/runtime/rpc/methods/workspaces/worktree-catalog-methods.ts',
      '/src/main/workspaces/watchers/stat-worker/worktree-stat-queries.ts'
    ],
    rootsName: 'the workspace-catalog rule in MAIN_LAZY_DOMAIN_RULES',
    why: 'Everyday repo/worktree catalog and stat queries must not load bots, agents, or remote chunks.'
  },
  {
    name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}chardet`,
    roots: ['/node_modules/chardet/lib/index.js'],
    rootsName: 'the chardet rule in MAIN_LAZY_DOMAIN_RULES',
    why: 'Git diff text encoding detection must not pull misc or unrelated feature domains.'
  },
  {
    name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}file-search`,
    roots: [
      '/src/main/runtime/rpc/methods/files/files-list-method.ts',
      '/src/main/runtime/files/search/file-search.ts'
    ],
    rootsName: 'the file-search rule in MAIN_LAZY_DOMAIN_RULES',
    why: 'files.list and file-search helpers must not load bots, agents, or misc chunks.'
  },
  {
    name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}media-preview`,
    roots: ['/src/main/media/backend-media-preview-reader.ts'],
    rootsName: 'the media-preview rule in MAIN_LAZY_DOMAIN_RULES',
    why: 'The first media request must not load unrelated features in the desktop process.'
  },
  {
    name: `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}link-preview`,
    roots: [
      '/src/main/runtime/rpc/methods/link-preview/link-preview.ts',
      '/src/main/link-preview/link-preview.ts',
      '/src/shared/browser/link-preview.ts'
    ],
    rootsName: 'the link-preview rule in MAIN_LAZY_DOMAIN_RULES',
    why: "A link's first hover card must not load unrelated feature code."
  },
  {
    name: 'main-lazy-browser',
    roots: ['/src/main/browser/hub/browser-hub.ts'],
    rootsName: 'the browser rule in MAIN_LAZY_DOMAIN_RULES',
    allowed: new Set([
      'main-lazy-backend-ready',
      'main-lazy-boot',
      'main-lazy-deferred',
      'packed-backend-lazy-browser-shared',
      // Saved-login vault helpers the browser shares with API keys.
      `${PACKED_LAZY_CHUNK_PREFIX}password-vault`,
      `${PACKED_BACKEND_LAZY_CHUNK_PREFIX}password-vault`
    ]),
    why: 'Opening the first tab must not load unrelated desktop features.'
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
    if ('rootsOnly' in isolated) {
      const unexpected = chunk.imports.filter(
        (id) => !isolated.allowed.has(byFileName.get(id)?.name ?? id)
      )
      if (normalizedIds.length !== isolated.roots.length || unexpected.length) {
        throw new Error(
          `[main-chunk-budget-guard] "${chunk.fileName}" must contain only its roots and allowed imports. ` +
            `Modules: ${normalizedIds.join(', ')}. Unexpected imports: ${unexpected.join(', ')}. ${isolated.why}`
        )
      }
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
