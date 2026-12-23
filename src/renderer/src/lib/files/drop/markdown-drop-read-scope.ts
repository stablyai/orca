import { takeMarkdownDropContent } from './markdown-drop-content-cache'
export { seedMarkdownDropContent, discardMarkdownDropContent } from './markdown-drop-content-cache'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { resolveExactWorktreeRoute } from '@/lib/workspace/ownership/worktree-owner-route'
import { resolveWorktreeOperationRouteResultForHost } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type {
  DocPreviewFileAccessResult,
  MarkdownDropReadScope
} from '../../../../../shared/document-preview/doc-preview-file-access'

export type MarkdownDropOwner = {
  workspaceId: string
  executionHostId: ExecutionHostId
  runtimeEnvironmentId: string | null
}

export function markdownDropWorkspaceRoot(owner: MarkdownDropOwner): string | null {
  const host = parseExecutionHostId(owner.executionHostId)
  if (
    !host ||
    host.kind === 'ssh' ||
    parseRelayedWslHostEnvironmentId(owner.runtimeEnvironmentId)
  ) {
    return null
  }
  const state = useAppStore.getState()
  if (owner.runtimeEnvironmentId) {
    const environment = state.runtimeEnvironments.find(
      (entry) => entry.id === owner.runtimeEnvironmentId
    )
    if (!environment || isWslHostRuntimeEnvironment(environment)) {
      return null
    }
  }
  const catalogHost = owner.runtimeEnvironmentId
    ? toRuntimeExecutionHostId(owner.runtimeEnvironmentId)
    : owner.executionHostId
  const worktree = findKnownWorktreeById(state, owner.workspaceId, catalogHost)
  if (!worktree || isWslUncPath(worktree.path)) {
    return null
  }
  const exact = resolveExactWorktreeRoute(state, worktree)
  const route =
    exact.kind === 'missing'
      ? resolveWorktreeOperationRouteResultForHost(state, owner.workspaceId, catalogHost)
      : exact
  if (route.kind !== 'resolved') {
    return null
  }
  const routeHost = route.route.executionHostId ?? 'local'
  const effectiveHost =
    routeHost === 'local' && route.route.runtimeEnvironmentId
      ? toRuntimeExecutionHostId(route.route.runtimeEnvironmentId)
      : routeHost
  return effectiveHost === owner.executionHostId &&
    (route.route.runtimeEnvironmentId ?? null) === owner.runtimeEnvironmentId
    ? worktree.path
    : null
}

export function markdownDropRelativePath(root: string, path: string): string | null {
  if (isWslUncPath(root) || isWslUncPath(path) || !/\.(md|mdx|markdown)$/i.test(path)) {
    return null
  }
  const windows = /^[a-z]:[\\/]/i.test(root) || root.startsWith('\\\\')
  const normalize = (value: string) => (windows ? value.replace(/\\/g, '/') : value)
  const base = normalize(root).replace(/\/+$/, '')
  const candidate = normalize(path)
  const prefix = base ? `${base}/` : '/'
  // A case-folded root can name a different directory on case-sensitive Windows volumes.
  if (!candidate.startsWith(prefix)) {
    return null
  }
  const relative = candidate.slice(prefix.length)
  return relative && !relative.split('/').some((part) => !part || part === '.' || part === '..')
    ? relative
    : null
}

const inFlight = new Map<string, Promise<DocPreviewFileAccessResult>>()

export async function readMarkdownDropContent(
  scope: MarkdownDropReadScope,
  filePath: string,
  useInitial = false
): Promise<{ content: string; isBinary: false }> {
  const relativePath = markdownDropRelativePath(scope.workspaceRoot, filePath)
  const windows =
    /^[a-z]:[\\/]/i.test(scope.workspaceRoot) || scope.workspaceRoot.startsWith('\\\\')
  const sameRelativePath =
    relativePath !== null &&
    (windows
      ? relativePath.toLowerCase() === scope.relativePath.toLowerCase()
      : relativePath === scope.relativePath)
  const current = () =>
    scope.version === 1 &&
    markdownDropWorkspaceRoot(scope as MarkdownDropOwner) === scope.workspaceRoot &&
    sameRelativePath
  if (!current()) {
    throw new Error('Markdown drop source is no longer available')
  }
  const key = JSON.stringify(scope)
  const initial = useInitial ? takeMarkdownDropContent(scope, filePath) : undefined
  if (useInitial && initial !== undefined) {
    return { content: initial, isBinary: false }
  }
  let pending = useInitial ? inFlight.get(key) : undefined
  if (!pending) {
    pending = callRuntimeRpc<DocPreviewFileAccessResult>(
      scope.runtimeEnvironmentId
        ? { kind: 'environment', environmentId: scope.runtimeEnvironmentId }
        : { kind: 'local' },
      'files.readDocPreview',
      {
        worktree: scope.workspaceId,
        relativePath,
        entryRelativePath: relativePath,
        implicitRootRelativePath: null,
        authorizedRootRelativePaths: [],
        strictCanonicalBoundary: true,
        markdownDrop: {
          version: 1,
          workspaceRoot: scope.workspaceRoot,
          canonicalRoot: scope.canonicalRoot,
          canonicalPath: scope.canonicalPath
        }
      }
    )
    inFlight.set(key, pending)
    const registered = pending
    void pending
      .finally(() => {
        if (inFlight.get(key) === registered) {
          inFlight.delete(key)
        }
      })
      .catch(() => undefined)
  }
  const result = await pending
  if (
    !current() ||
    result.isBinary ||
    result.markdownDropProof?.version !== 1 ||
    result.markdownDropProof.canonicalRoot !== scope.canonicalRoot ||
    result.markdownDropProof.canonicalPath !== scope.canonicalPath
  ) {
    throw new Error('Markdown drop source could not be verified')
  }
  return { content: result.content, isBinary: false }
}
