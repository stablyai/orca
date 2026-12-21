import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store/index'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { resolveExactWorktreeRoute } from '@/lib/workspace/ownership/worktree-owner-route'
import { resolveWorktreeOperationRouteResultForHost } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import type { DocPreviewFileAccessResult } from '../../../../../../shared/document-preview/doc-preview-file-access'

type PreviewOwner = {
  workspaceId: string
  executionHostId: ExecutionHostId
  runtimeEnvironmentId: string | null
}

function workspaceRoot(owner: PreviewOwner): string | null {
  const state = useAppStore.getState()
  const catalogHost = owner.runtimeEnvironmentId
    ? toRuntimeExecutionHostId(owner.runtimeEnvironmentId)
    : owner.executionHostId
  const worktree = findKnownWorktreeById(state, owner.workspaceId, catalogHost)
  if (!worktree) {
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
  if (
    effectiveHost !== owner.executionHostId ||
    (route.route.runtimeEnvironmentId ?? null) !== owner.runtimeEnvironmentId
  ) {
    return null
  }
  return worktree.path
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
  if (!candidate.startsWith(prefix)) {
    return null
  }
  const relative = candidate.slice(prefix.length)
  return relative && !relative.split('/').some((part) => !part || part === '.' || part === '..')
    ? relative
    : null
}

export function captureMarkdownDropPreview(
  owner: PreviewOwner,
  path: string,
  placementWorkspaceId: string
) {
  const host = parseExecutionHostId(owner.executionHostId)
  // Direct SSH and WSL aliases cannot prove this local/runtime canonical boundary.
  if (!host || host.kind === 'ssh') {
    return null
  }
  const root = workspaceRoot(owner)
  const relativePath = root && markdownDropRelativePath(root, path)
  if (!root || !relativePath) {
    return null
  }
  return {
    async open(assertCurrent: () => boolean): Promise<boolean> {
      const current = () => assertCurrent() && workspaceRoot(owner) === root
      let result: DocPreviewFileAccessResult
      try {
        if (!current()) {
          return false
        }
        result = await callRuntimeRpc<DocPreviewFileAccessResult>(
          owner.runtimeEnvironmentId
            ? { kind: 'environment', environmentId: owner.runtimeEnvironmentId }
            : { kind: 'local' },
          'files.readDocPreview',
          {
            worktree: owner.workspaceId,
            relativePath,
            entryRelativePath: relativePath,
            implicitRootRelativePath: null,
            authorizedRootRelativePaths: [],
            strictCanonicalBoundary: true
          }
        )
      } catch {
        return false
      }
      if (!current() || result.isBinary || result.canonicalBoundaryVerified !== true) {
        return false
      }
      try {
        let settle!: (accepted: boolean) => void
        const placement = new Promise<boolean>((resolve) => {
          settle = resolve
        })
        const accepted = useAppStore.getState().openMarkdownPreview(
          {
            filePath: path,
            relativePath,
            worktreeId: owner.workspaceId,
            runtimeEnvironmentId: owner.runtimeEnvironmentId,
            language: 'markdown',
            externalSshTargetId: undefined
          },
          {
            placementWorkspaceId,
            preloadedContent: result.content,
            onPlacementSettled: settle
          }
        )
        return accepted && (await placement)
      } catch {
        return false
      }
    }
  }
}
