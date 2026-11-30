import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import {
  getRuntimeGitBranchDiff,
  getRuntimeGitCommitDiff,
  getRuntimeGitDiff
} from '@/runtime/source-control/git/runtime-git-diff-client'
import { getRuntimeGitScope } from '@/runtime/source-control/git/runtime-git-client-context'
import type { DiffContent, InFlightContentRead } from './editor-panel-content-types'
import { canUseChangesModeForFile } from '../view-mode/editor-panel-file-mode'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'
import { stampCleanTabDiskBaseline } from '../external-changes/editor-clean-tab-disk-baseline'
import { translate } from '@/i18n/i18n'
import { isWslDistroNotRunningRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { runWithFinally } from '@/lib/run-with-finally'

const inFlightDiffReads = new Map<string, InFlightContentRead<DiffContent>>()

export type EditorPanelDiffContentLoader = (
  file: OpenFile | null,
  options?: EditorPanelContentLoadOptions
) => Promise<void>

type UseEditorPanelDiffContentLoaderParams = {
  diffReadGenerationCounterRef: MutableRefObject<number>
  diffReadGenerationRef: MutableRefObject<Record<string, number>>
  outstandingDiffReadsRef: MutableRefObject<Record<string, number>>
  setDiffContents: Dispatch<SetStateAction<Record<string, DiffContent>>>
}

function inFlightDiffKey(
  file: OpenFile,
  connectionId: string | undefined,
  compareAgainstHead = false
): string {
  const branch =
    file.diffSource === 'branch' && file.branchCompare
      ? `${file.branchCompare.baseOid ?? ''}..${file.branchCompare.headOid ?? ''}::${file.branchOldPath ?? ''}`
      : ''
  const commit =
    file.diffSource === 'commit' && file.commitCompare
      ? `${file.commitCompare.parentOid ?? 'empty-tree'}..${file.commitCompare.commitOid}::${file.branchOldPath ?? ''}`
      : ''
  return `${connectionId ?? ''}::${file.diffSource ?? ''}::${file.diffEncoding ?? 'utf-8'}::${compareAgainstHead ? 'head' : 'default'}::${file.filePath}::${file.branchOldPath ?? ''}::${branch}::${commit}`
}

export function useEditorPanelDiffContentLoader({
  diffReadGenerationCounterRef,
  diffReadGenerationRef,
  outstandingDiffReadsRef,
  setDiffContents
}: UseEditorPanelDiffContentLoaderParams): EditorPanelDiffContentLoader {
  return useCallback(
    async (file: OpenFile | null, options?: EditorPanelContentLoadOptions): Promise<void> => {
      if (!file || (file.mode === 'edit' && !canUseChangesModeForFile(file))) {
        return
      }
      const generation = diffReadGenerationCounterRef.current + 1
      diffReadGenerationCounterRef.current = generation
      diffReadGenerationRef.current[file.id] = generation
      outstandingDiffReadsRef.current[file.id] = generation
      await runWithFinally(
        async () => {
          try {
            const worktreePath = file.filePath.slice(
              0,
              file.filePath.length - file.relativePath.length - 1
            )
            const branchCompare =
              file.branchCompare?.baseOid &&
              file.branchCompare.headOid &&
              file.branchCompare.mergeBase
                ? file.branchCompare
                : null
            const commitCompare = file.commitCompare?.commitOid ? file.commitCompare : null
            const { connectionId, target: fileTarget } = getEditorFileReadContext(
              useAppStore.getState(),
              file,
              worktreePath
            )
            const encodingArgs = file.diffEncoding ? { encoding: file.diffEncoding } : {}
            const gitScope = getRuntimeGitScope(fileTarget, connectionId)
            const effectiveDiffSource: typeof file.diffSource =
              file.mode === 'edit' ? 'unstaged' : file.diffSource
            const compareAgainstHead = file.mode === 'edit'
            const wake = options?.wakeWslDistro ? { wakeWslDistro: true } : undefined
            // A background reload must not join (and inherit the refusal of) a wake, or vice versa.
            const key = `${inFlightDiffKey(
              { ...file, diffSource: effectiveDiffSource },
              gitScope ?? undefined,
              compareAgainstHead
            )}${wake ? '::wake' : ''}`
            const registeredRead = inFlightDiffReads.get(key)
            if (
              options?.force &&
              (options.externalEventGeneration === undefined ||
                registeredRead?.externalEventGeneration !== options.externalEventGeneration)
            ) {
              // Forced reloads must bypass deduped reads that predate external changes.
              inFlightDiffReads.delete(key)
            }
            let pending = inFlightDiffReads.get(key)
            if (!pending) {
              const promise: Promise<DiffContent> =
                effectiveDiffSource === 'commit'
                  ? commitCompare
                    ? getRuntimeGitCommitDiff(
                        {
                          target: fileTarget,
                          worktreeId: file.worktreeId,
                          worktreePath,
                          connectionId
                        },
                        {
                          commitOid: commitCompare.commitOid,
                          parentOid: commitCompare.parentOid,
                          ...encodingArgs,
                          filePath: file.relativePath,
                          oldPath: file.branchOldPath
                        },
                        wake
                      )
                    : Promise.reject(new Error('Missing commit comparison for diff tab.'))
                  : effectiveDiffSource === 'branch' && branchCompare
                    ? getRuntimeGitBranchDiff(
                        {
                          target: fileTarget,
                          worktreeId: file.worktreeId,
                          worktreePath,
                          connectionId
                        },
                        {
                          compare: {
                            baseRef: branchCompare.baseRef,
                            baseOid: branchCompare.baseOid!,
                            headOid: branchCompare.headOid!,
                            mergeBase: branchCompare.mergeBase!
                          },
                          ...encodingArgs,
                          filePath: file.relativePath,
                          oldPath: file.branchOldPath
                        },
                        wake
                      )
                    : getRuntimeGitDiff(
                        {
                          target: fileTarget,
                          worktreeId: file.worktreeId,
                          worktreePath,
                          connectionId
                        },
                        {
                          ...encodingArgs,
                          filePath: file.relativePath,
                          staged: effectiveDiffSource === 'staged',
                          compareAgainstHead,
                          ...(effectiveDiffSource === 'staged' && file.branchOldPath
                            ? { oldPath: file.branchOldPath }
                            : {})
                        },
                        wake
                      )
              pending = { externalEventGeneration: options?.externalEventGeneration, promise }
              inFlightDiffReads.set(key, pending)
              queueMicrotask(() => {
                if (inFlightDiffReads.get(key) === pending) {
                  inFlightDiffReads.delete(key)
                }
              })
            }
            const result = await pending.promise
            if (diffReadGenerationRef.current[file.id] !== generation) {
              return
            }
            const content: DiffContent = { ...result, requestedEncoding: file.diffEncoding }
            if (
              result.kind === 'text' &&
              file.diffEncoding &&
              result.encoding !== file.diffEncoding
            ) {
              content.loadError = translate(
                'auto.components.editor.EditorPanelActionsMenu.updateHost',
                'Update Orca on the workspace host to view this diff in GB18030.'
              )
            }
            setDiffContents((prev) => ({ ...prev, [file.id]: content }))
            // Why: an unstaged diff saves its modified side to the working-tree file, so that side is its baseline.
            if (
              !file.diffEncoding &&
              file.diffSource === 'unstaged' &&
              result.kind === 'text' &&
              result.largeDiffRenderLimit === undefined
            ) {
              stampCleanTabDiskBaseline(file.id, {
                content: result.modifiedContent,
                isBinary: false
              })
            }
          } catch (err) {
            if (diffReadGenerationRef.current[file.id] !== generation) {
              return
            }
            setDiffContents((prev) => {
              const cached = prev[file.id]
              // Keep a draft's comparison or a stopped WSL host's last read across a failed refresh.
              if (
                cached &&
                cached.requestedEncoding === file.diffEncoding &&
                (isWslDistroNotRunningRefusal(err) ||
                  (file.diffSource === 'unstaged' &&
                    cached.kind === 'text' &&
                    !cached.loadError &&
                    useAppStore.getState().editorDrafts[file.id] !== undefined))
              ) {
                return prev
              }
              const message = translate(
                'auto.components.editor.EditorPanel.diffLoadError',
                'Error loading diff: {{error}}',
                {
                  error: String(err)
                }
              )
              return {
                ...prev,
                [file.id]: {
                  requestedEncoding: file.diffEncoding,
                  kind: 'text',
                  originalContent: '',
                  modifiedContent: '',
                  loadError: message,
                  originalIsBinary: false,
                  modifiedIsBinary: false
                }
              }
            })
          }
        },
        () => {
          if (outstandingDiffReadsRef.current[file.id] === generation) {
            delete outstandingDiffReadsRef.current[file.id]
          }
        }
      )
    },
    [diffReadGenerationCounterRef, diffReadGenerationRef, outstandingDiffReadsRef, setDiffContents]
  )
}
