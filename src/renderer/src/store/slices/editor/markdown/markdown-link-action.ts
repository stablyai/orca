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
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { getOpenedEditFileIdAfterOpen } from '../file-ids/editor-file-ids'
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
      if (!target) {
        return
      }
      if (target.kind === 'anchor') {
        return
      }
      if (target.kind === 'external') {
        openMarkdownExternalUrl(target.url, {
          state: initialState,
          worktreeId: ctx.worktreeId,
          sourceOwner,
          destination: 'orca'
        })
        return
      }
      if (target.kind === 'file') {
        const { line, column } = target
        if (target.relativePath === undefined) {
          if (sourceOwner.kind === 'runtime' && ctx.worktreeId) {
            // The paired opener uses the initialized editor store to reveal the target tab.
            const { openPairedMarkdownFileLink } =
              await import('@/components/editor/markdown/link-routing/open-paired-markdown-file-link')
            await openPairedMarkdownFileLink({
              absolutePath: target.absolutePath,
              worktreeId: ctx.worktreeId,
              environmentId: sourceOwner.runtimeEnvironmentId,
              previewAnchor: new URL(target.uri).hash.slice(1) || undefined,
              line,
              column
            })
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
        } else {
          let stats: { isDirectory: boolean }
          try {
            stats = await statRuntimePath(fileContext, target.absolutePath)
          } catch {
            toast.error(
              translate('auto.store.slices.editor.f2e00db373', 'File not found: {{value0}}', {
                value0: target.relativePath
              })
            )
            return
          }
          if (stats.isDirectory) {
            toast.error(
              translate(
                'auto.store.slices.editor.51f15c37d3',
                'Cannot open directory: {{value0}}',
                {
                  value0: target.relativePath
                }
              )
            )
            return
          }
        }

        get().openFile(
          {
            filePath: target.absolutePath,
            relativePath: target.relativePath ?? target.absolutePath,
            worktreeId: ctx.worktreeId,
            runtimeEnvironmentId: sourceRuntimeEnvironmentId,
            language: detectLanguage(target.absolutePath),
            mode: 'edit'
          },
          {
            preview: true,
            targetGroupId: get().activeGroupIdByWorktree?.[ctx.worktreeId],
            recordReplacedPreview: true
          }
        )
        if (line !== undefined) {
          const fileId = getOpenedEditFileIdAfterOpen(get(), target.absolutePath, ctx.worktreeId)
          scheduleEditorLineReveal(get, target.absolutePath, line, column, fileId)
        }
        return
      }

      const { absolutePath, relativePath, line, column } = target
      let stats: { isDirectory: boolean }
      try {
        stats = await statRuntimePath(fileContext, absolutePath)
      } catch {
        toast.error(
          translate('auto.store.slices.editor.f2e00db373', 'File not found: {{value0}}', {
            value0: relativePath
          })
        )
        return
      }
      if (stats.isDirectory) {
        toast.error(
          translate('auto.store.slices.editor.51f15c37d3', 'Cannot open directory: {{value0}}', {
            value0: relativePath
          })
        )
        return
      }

      get().openFile(
        {
          filePath: absolutePath,
          relativePath,
          worktreeId: ctx.worktreeId,
          runtimeEnvironmentId: sourceRuntimeEnvironmentId,
          language: 'markdown',
          mode: 'edit'
        },
        {
          preview: true,
          targetGroupId: get().activeGroupIdByWorktree?.[ctx.worktreeId],
          recordReplacedPreview: true
        }
      )

      if (line !== undefined) {
        const fileId = getOpenedEditFileIdAfterOpen(get(), absolutePath, ctx.worktreeId)
        // Why: MonacoEditor drops the reveal if the file stays in rich mode; switch to source using the resolved owner-qualified id.
        get().setMarkdownViewMode(fileId, 'source')
        scheduleEditorLineReveal(get, absolutePath, line, column, fileId)
      }
    }
  }
}
