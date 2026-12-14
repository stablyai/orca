import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { getLocalAgentPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { getCachedLocalProjectRuntimeWslContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import {
  isCompleteAgentInventoryKey,
  localAgentInventoryContextKey
} from '@/runtime/hosts/preflight/local-preflight-context-key'

const HOST_CONTEXT_KEY = 'host'
const MAX_MEMO_ENTRIES = 256

type MemoEntry = { inputs: readonly unknown[]; contextKey: string }

// Why memoized: detection selectors run on every store write, and the context only moves with these.
const contextKeyMemo = new Map<string, MemoEntry>()
const nonHostContextMemo = new WeakMap<AppState['localDetectedAgentIdsByContext'], boolean>()

function contextInputs(state: AppState): readonly unknown[] {
  const wsl = getCachedLocalProjectRuntimeWslContext()
  return [
    state.activeRepoId,
    state.activeWorktreeId,
    state.activeWorkspaceExecutionHostId,
    state.projects,
    state.repos,
    state.settings,
    selectWorktreesByRepo(state),
    selectFolderWorkspaces(state),
    state.projectGroups,
    wsl.wslAvailable,
    wsl.availableWslDistros
  ]
}

function sameInputs(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]))
}

function agentContextKey(state: AppState, worktreeId: string): string {
  const inputs = contextInputs(state)
  const cached = contextKeyMemo.get(worktreeId)
  if (cached && sameInputs(cached.inputs, inputs)) {
    return cached.contextKey
  }
  // The same key ensureDetectedAgents(worktreeId) stores this workspace's enabled list under.
  const contextKey = localAgentInventoryContextKey(
    getLocalAgentPreflightContext(state, undefined, undefined, worktreeId)
  )
  if (!cached && contextKeyMemo.size >= MAX_MEMO_ENTRIES) {
    contextKeyMemo.clear()
  }
  contextKeyMemo.set(worktreeId, { inputs, contextKey })
  return contextKey
}

function hasNonHostContext(byContext: AppState['localDetectedAgentIdsByContext']): boolean {
  let cached = nonHostContextMemo.get(byContext)
  if (cached === undefined) {
    cached = Object.keys(byContext).some(
      (key) => !isCompleteAgentInventoryKey(key) && key !== HOST_CONTEXT_KEY
    )
    nonHostContextMemo.set(byContext, cached)
  }
  return cached
}

/**
 * The runtime context a local workspace's agent list must be read from, or null to keep the
 * shared list. The shared list holds whichever local context detected last, so it is only
 * trustworthy while every local detection ran on the native host (Mac, Linux, Windows-only).
 */
export function getLocalDetectionContextKey(state: AppState, worktreeId: string): string | null {
  if (getRendererAppPlatform() !== 'win32') {
    return null
  }
  const contextKey = agentContextKey(state, worktreeId)
  return contextKey !== HOST_CONTEXT_KEY || hasNonHostContext(state.localDetectedAgentIdsByContext)
    ? contextKey
    : null
}
