import { openDroppedMarkdownPreview } from './open-dropped-markdown-preview'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  markdownDropRelativePath,
  markdownDropWorkspaceRoot,
  seedMarkdownDropContent,
  readMarkdownDropContent,
  type MarkdownDropOwner
} from '@/lib/files/drop/markdown-drop-read-scope'
import { useAppStore } from '@/store/index'
import { resolveMarkdownPreviewTarget } from '@/store/slices/editor/file-ids/editor-file-ids'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import type {
  DocPreviewFileAccessResult,
  MarkdownDropReadScope
} from '../../../../../../shared/document-preview/doc-preview-file-access'

export { markdownDropRelativePath } from '@/lib/files/drop/markdown-drop-read-scope'

export function captureMarkdownDropPreview(
  owner: MarkdownDropOwner,
  path: string,
  placementWorkspaceId: string
) {
  // A paired layout owner must preserve the scope when it draws or restores the tab.
  if (
    owner.runtimeEnvironmentId &&
    !serverLayoutApplyRoute(owner.runtimeEnvironmentId, placementWorkspaceId)
      ?.holdsMarkdownDropScope
  ) {
    return null
  }
  const root = markdownDropWorkspaceRoot(owner)
  const relativePath = root && markdownDropRelativePath(root, path)
  if (!root || !relativePath) {
    return null
  }
  return {
    async open(assertCurrent: () => boolean): Promise<boolean> {
      const current = () => assertCurrent() && markdownDropWorkspaceRoot(owner) === root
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
            strictCanonicalBoundary: true,
            markdownDrop: { version: 1, workspaceRoot: root }
          }
        )
      } catch {
        return false
      }
      const proof = result.markdownDropProof
      if (
        !current() ||
        result.isBinary ||
        result.canonicalBoundaryVerified !== true ||
        proof?.version !== 1 ||
        !proof.canonicalRoot ||
        !proof.canonicalPath
      ) {
        return false
      }
      const scope: MarkdownDropReadScope = {
        ...owner,
        version: 1,
        workspaceRoot: root,
        relativePath,
        canonicalRoot: proof.canonicalRoot,
        canonicalPath: proof.canonicalPath,
        generation: createNonSecureContextUuid()
      }
      const file = {
        filePath: path,
        relativePath,
        worktreeId: owner.workspaceId,
        runtimeEnvironmentId: owner.runtimeEnvironmentId,
        language: 'markdown',
        externalSshTargetId: undefined
      }
      const resolvePaths = () => {
        const state = useAppStore.getState()
        const target = resolveMarkdownPreviewTarget(state, file, owner.runtimeEnvironmentId)
        return [target.id, target.sourceFileId].map((id) => ({
          id,
          path: state.openFiles.find((open) => open.id === id)?.filePath ?? path
        }))
      }
      const reused = resolvePaths()
      try {
        for (const candidate of reused) {
          if (candidate.path !== path) await readMarkdownDropContent(scope, candidate.path)
        }
      } catch {
        return false
      }
      if (!current() || JSON.stringify(resolvePaths()) !== JSON.stringify(reused)) return false
      seedMarkdownDropContent(scope, result.content, path)
      return openDroppedMarkdownPreview(
        useAppStore.getState,
        {
          filePath: path,
          relativePath,
          worktreeId: owner.workspaceId,
          runtimeEnvironmentId: owner.runtimeEnvironmentId,
          language: 'markdown',
          externalSshTargetId: undefined
        },
        placementWorkspaceId,
        scope
      )
    }
  }
}
