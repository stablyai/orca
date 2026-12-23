import { openRichMarkdownLink } from './open-rich-markdown-link'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import {
  isLocalPathOpenBlocked,
  showLocalPathOpenBlockedToast
} from '@/lib/files/os-open/local-path-open-guard'
import { getLinkSourceLocalOpenOwner } from '@/lib/links/ownership/link-source-local-open-owner'
import { openMarkdownExternalUrl } from '@/components/editor/markdown/link-routing/markdown-external-url-open'
import { resolveMarkdownLinkTarget } from '@/components/editor/markdown/link-routing/markdown-internal-links'
import { lineRevealNeedsSourceView } from '@/components/editor/view-mode/markdown-preview-controls'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import type { EditorFileOperationProvenance } from '@/lib/editor/file-operations/editor-file-operation-provenance'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { scheduleEditorLineReveal } from '../focus/editor-focus-reveal'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'

export function createMarkdownLinkAction(
  _set: EditorSet,
  get: EditorGet
): Pick<EditorSlice, 'activateMarkdownLink'> {
  return {
    activateMarkdownLink: async (rawHref, ctx) => {
      const initialState = get()
      let inferredRuntimeEnvironmentId: string | null | undefined
      if (!ctx.sourceOwner && ctx.runtimeEnvironmentId === undefined) {
        const inferredRuntimeOwners = new Set(
          initialState.openFiles
            .filter(
              (file) => file.filePath === ctx.sourceFilePath && file.worktreeId === ctx.worktreeId
            )
            .map((file) => file.runtimeEnvironmentId?.trim() || null)
        )
        if (inferredRuntimeOwners.size > 1) {
          return
        }
        inferredRuntimeEnvironmentId =
          inferredRuntimeOwners.size === 1 ? [...inferredRuntimeOwners][0] : undefined
      }
      const sourceRuntimeEnvironmentId =
        ctx.sourceOwner?.kind === 'runtime'
          ? ctx.sourceOwner.runtimeEnvironmentId
          : ctx.sourceOwner
            ? null
            : ctx.runtimeEnvironmentId !== undefined
              ? ctx.runtimeEnvironmentId
              : inferredRuntimeEnvironmentId
      const runtimeOwnerId = sourceRuntimeEnvironmentId?.trim() || null
      const resolvedConnectionId =
        ctx.sourceOwner || runtimeOwnerId
          ? undefined
          : getConnectionIdForFileFromState(initialState, ctx.worktreeId, ctx.sourceFilePath)
      const sourceOwner: HttpLinkSourceOwner =
        ctx.sourceOwner ??
        (runtimeOwnerId
          ? { kind: 'runtime', runtimeEnvironmentId: runtimeOwnerId }
          : resolvedConnectionId === undefined
            ? { kind: 'unknown' }
            : resolvedConnectionId === null
              ? { kind: 'local' }
              : { kind: 'ssh', connectionId: resolvedConnectionId })
      if (sourceOwner.kind === 'unknown') {
        return
      }
      const sourceConnectionId = sourceOwner.kind === 'ssh' ? sourceOwner.connectionId : undefined
      const fileContext = {
        target: runtimeTargetForOwnerEnvironment(runtimeOwnerId),
        worktreeId: ctx.worktreeId,
        worktreePath: ctx.worktreeRoot,
        connectionId: sourceConnectionId
      }
      const target = resolveMarkdownLinkTarget(rawHref, ctx.sourceFilePath, ctx.worktreeRoot)
      if (!target || target.kind === 'anchor') {
        return
      }
      if (target.kind === 'external') {
        openMarkdownExternalUrl(target.url, {
          state: initialState,
          worktreeId: ctx.worktreeId,
          sourceOwner
        })
        return
      }

      const isCurrent = beginLinkOpenRequest()
      const openEditTarget = (
        file: {
          filePath: string
          relativePath: string
          worktreeId: string
          runtimeEnvironmentId: string | null | undefined
          externalSshTargetId?: string
          terminalArtifactGrantId?: string
          readOnly?: true
          operationProvenance?: EditorFileOperationProvenance
        },
        line: number | undefined,
        column: number | undefined
      ): void => {
        const language = detectLanguage(file.filePath)
        const document = {
          filePath: file.filePath,
          relativePath: file.relativePath,
          worktreeId: file.worktreeId,
          runtimeEnvironmentId: file.runtimeEnvironmentId,
          language,
          mode: 'edit' as const,
          ...(file.externalSshTargetId ? { externalSshTargetId: file.externalSshTargetId } : {}),
          ...(file.terminalArtifactGrantId
            ? { terminalArtifactGrantId: file.terminalArtifactGrantId }
            : {}),
          ...(file.readOnly ? { readOnly: file.readOnly } : {}),
          ...(file.operationProvenance ? { operationProvenance: file.operationProvenance } : {})
        }
        const linkedDocument =
          language === 'markdown' &&
          line === undefined &&
          file.worktreeId === ctx.worktreeId &&
          ctx.onMarkdownOpened
        if (linkedDocument) {
          void openRichMarkdownLink(get(), document, target.anchor, linkedDocument, isCurrent)
          return
        }
        const opened = get().openFile(document, {
          preview: true,
          targetGroupId: get().activeGroupIdByWorktree?.[file.worktreeId],
          recordReplacedPreview: true,
          requireSelectionForResult:
            line !== undefined || (Boolean(target.anchor) && language === 'markdown')
        })
        const finishNavigation = (fileId: string | undefined): void => {
          if (!fileId || !isCurrent()) {
            return
          }
          // openFile already cleared any earlier anchor; the markdown surface drops it in source mode.
          if (target.anchor && line === undefined && language === 'markdown') {
            get().setPendingMarkdownAnchor({ fileId, anchor: target.anchor })
          }
          if (line !== undefined) {
            // Why: MonacoEditor drops the reveal if the file stays in rich mode; switch to source using the resolved owner-qualified id.
            if (lineRevealNeedsSourceView(file.filePath, language)) {
              get().setMarkdownViewMode(fileId, 'source')
            }
            scheduleEditorLineReveal(get, file.filePath, line, column, fileId)
          }
        }
        if (typeof opened === 'string') {
          finishNavigation(opened)
        } else {
          void opened.then(finishNavigation)
        }
      }

      /** Toasts and resolves false when the target is missing or a directory. */
      const canOpenLinkTarget = async (displayPath: string): Promise<boolean> => {
        try {
          const stats = await statRuntimePath(fileContext, target.absolutePath)
          if (!isCurrent()) {
            return false
          }
          if (stats.isDirectory) {
            toast.error(
              translate(
                'auto.store.slices.editor.51f15c37d3',
                'Cannot open directory: {{value0}}',
                { value0: displayPath }
              )
            )
            return false
          }
          return true
        } catch {
          if (isCurrent()) {
            toast.error(
              translate('auto.store.slices.editor.f2e00db373', 'File not found: {{value0}}', {
                value0: displayPath
              })
            )
          }
          return false
        }
      }

      if (
        sourceOwner.kind === 'ssh' ||
        (target.kind === 'file' && target.relativePath === undefined)
      ) {
        if (sourceOwner.kind === 'runtime' || sourceOwner.kind === 'ssh') {
          // Why dynamic import: store slices must not statically import store-consuming modules (breaks store init cycle).
          const [
            { resolveRemoteMarkdownFileLink, showRemoteMarkdownFileResolutionError },
            { activateAndRevealWorkspace }
          ] = await Promise.all([
            import('@/components/editor/markdown/link-routing/markdown-remote-file-link'),
            import('@/lib/workspace/activation/worktree-activation')
          ])
          if (!isCurrent()) {
            return
          }
          const resolution = await resolveRemoteMarkdownFileLink({
            sourceOwner,
            sourceWorktreeId: ctx.worktreeId,
            worktreeRoot: ctx.worktreeRoot,
            absolutePath: target.absolutePath,
            getState: get,
            isCurrent
          })
          if (resolution.kind === 'aborted' || !isCurrent()) {
            return
          }
          if (resolution.kind === 'directory' || resolution.kind === 'error') {
            showRemoteMarkdownFileResolutionError(resolution)
            return
          }
          if (resolution.kind === 'workspace-file') {
            if (resolution.worktreeId !== ctx.worktreeId) {
              activateAndRevealWorkspace(resolution.worktreeId, {
                providesInitialSurface: true,
                executionHostId: resolution.executionHostId
              })
            }
            openEditTarget(
              {
                filePath: resolution.absolutePath,
                relativePath: resolution.relativePath,
                worktreeId: resolution.worktreeId,
                runtimeEnvironmentId: resolution.runtimeEnvironmentId
              },
              target.line,
              target.column
            )
            return
          }
          openEditTarget(
            {
              filePath: resolution.absolutePath,
              relativePath: resolution.relativePath,
              worktreeId: resolution.worktreeId,
              runtimeEnvironmentId: resolution.runtimeEnvironmentId,
              terminalArtifactGrantId: resolution.terminalArtifactGrantId,
              readOnly: resolution.readOnly
            },
            target.line,
            target.column
          )
          return
        }
        if (
          isLocalPathOpenBlocked(
            getLinkSourceLocalOpenOwner(initialState, sourceOwner, ctx.worktreeId)
          )
        ) {
          // Outside-worktree file:// is client-local; never interpret remote runtime/SSH paths as desktop files.
          showLocalPathOpenBlockedToast()
          return
        }
        const [{ findLocalLinkOwnerWorktree }, { activateAndRevealWorkspace }] = await Promise.all([
          import('./markdown-link-owner-worktree'),
          import('@/lib/workspace/activation/worktree-activation')
        ])
        if (!isCurrent()) {
          return
        }
        const owner = findLocalLinkOwnerWorktree(get(), target.absolutePath, ctx.worktreeId)
        // Why: a broken link must not switch worktrees before reporting that it cannot open.
        if (owner && !(await canOpenLinkTarget(owner.relativePath))) {
          return
        }
        const ownerActivated =
          owner !== null &&
          activateAndRevealWorkspace(owner.worktreeId, { providesInitialSurface: true })
        openEditTarget(
          {
            filePath: target.absolutePath,
            relativePath: ownerActivated ? owner.relativePath : target.absolutePath,
            worktreeId: ownerActivated ? owner.worktreeId : ctx.worktreeId,
            runtimeEnvironmentId: sourceRuntimeEnvironmentId
          },
          target.line,
          target.column
        )
        return
      }

      const displayPath = target.relativePath ?? target.absolutePath
      if (!(await canOpenLinkTarget(displayPath))) {
        return
      }

      openEditTarget(
        {
          filePath: target.absolutePath,
          relativePath: displayPath,
          worktreeId: ctx.worktreeId,
          runtimeEnvironmentId: sourceRuntimeEnvironmentId
        },
        target.line,
        target.column
      )
    }
  }
}
