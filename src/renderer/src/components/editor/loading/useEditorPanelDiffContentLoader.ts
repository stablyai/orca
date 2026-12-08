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
import type {
  DiffContent,
  InFlightContentRead,
  OutstandingDiffRead
} from './editor-panel-content-types'
import { canUseChangesModeForFile } from '../view-mode/editor-panel-file-mode'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'
import { stampCleanTabDiskBaseline } from '../external-changes/editor-clean-tab-disk-baseline'
import { translate } from '@/i18n/i18n'
import { isWslDistroNotRunningRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { runWithFinally } from '@/lib/run-with-finally'
import {
  getGitDiffEncodingOptions,
  gitDiffEncodingKey
} from '../../../../../shared/git/diff/git-diff-encoding'

const inFlightDiffReads = new Map<string, InFlightContentRead<DiffContent>>()

export type EditorPanelDiffContentLoader = (
  file: OpenFile | null,
  options?: EditorPanelContentLoadOptions
) => Promise<void>

type UseEditorPanelDiffContentLoaderParams = {
  diffReadGenerationCounterRef: MutableRefObject<number>
  diffReadGenerationRef: MutableRefObject<Record<string, number>>
  outstandingDiffReadsRef: MutableRefObject<Record<string, OutstandingDiffRead>>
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
  return `${connectionId ?? ''}::${file.diffSource ?? ''}::${compareAgainstHead ? 'head' : 'default'}::${file.filePath}::${file.branchOldPath ?? ''}::${branch}::${commit}`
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
      const { settings } = useAppStore.getState()
      const encoding = getGitDiffEncodingOptions(
        settings?.diffFileEncoding,
        settings?.diffGuessFileEncoding,
        file.diffEncoding
      )
      const encodingKey = gitDiffEncodingKey(encoding)
      const generation = diffReadGenerationCounterRef.current + 1
      diffReadGenerationCounterRef.current = generation
      diffReadGenerationRef.current[file.id] = generation
      outstandingDiffReadsRef.current[file.id] = { generation, encodingKey }
      const isCurrentRead = (): boolean => {
        const current = useAppStore.getState().settings
        return (
          diffReadGenerationRef.current[file.id] === generation &&
          gitDiffEncodingKey(
            getGitDiffEncodingOptions(
              current?.diffFileEncoding,
              current?.diffGuessFileEncoding,
              file.diffEncoding
            )
          ) === encodingKey
        )
      }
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
            const gitScope = getRuntimeGitScope(fileTarget, connectionId)
            const effectiveDiffSource: typeof file.diffSource =
              file.mode === 'edit' ? 'unstaged' : file.diffSource
            const compareAgainstHead = file.mode === 'edit'
            const wake = options?.wakeWslDistro ? { wakeWslDistro: true } : undefined
            const readOptions = { ...wake, encoding }
            // A background reload must not join (and inherit the refusal of) a wake, or vice versa.
            const key = `${inFlightDiffKey(
              { ...file, diffSource: effectiveDiffSource },
              gitScope ?? undefined,
              compareAgainstHead
            )}${wake ? '::wake' : ''}::${encodingKey}`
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
                          filePath: file.relativePath,
                          oldPath: file.branchOldPath
                        },
                        readOptions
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
                          filePath: file.relativePath,
                          oldPath: file.branchOldPath
                        },
                        readOptions
                      )
                    : getRuntimeGitDiff(
                        {
                          target: fileTarget,
                          worktreeId: file.worktreeId,
                          worktreePath,
                          connectionId
                        },
                        {
                          filePath: file.relativePath,
                          staged: effectiveDiffSource === 'staged',
                          compareAgainstHead,
                          ...(effectiveDiffSource === 'staged' && file.branchOldPath
                            ? { oldPath: file.branchOldPath }
                            : {})
                        },
                        readOptions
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
            if (!isCurrentRead()) {
              return
            }
            const content: DiffContent = {
              ...result,
              encodingKey,
              requestedEncoding: file.diffEncoding
            }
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
              stampCleanTabDiskBaseline(
                file.id,
                { content: result.modifiedContent, isBinary: false },
                result.modifiedUtf8DiskSignature
              )
            }
          } catch (err) {
            if (!isCurrentRead()) {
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
                  encodingKey,
                  kind: 'text',
                  originalContent: '',
                  modifiedContent: file.mode === 'diff' ? '' : message,
                  loadError: message,
                  originalIsBinary: false,
                  modifiedIsBinary: false
                }
              }
            })
          }
        },
        () => {
          if (outstandingDiffReadsRef.current[file.id]?.generation === generation) {
            delete outstandingDiffReadsRef.current[file.id]
          }
        }
      )
    },
    [diffReadGenerationCounterRef, diffReadGenerationRef, outstandingDiffReadsRef, setDiffContents]
  )
}
