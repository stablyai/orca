import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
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
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  getGitDiffEncodingOptions,
  gitDiffEncodingKey
} from '../../../../../shared/git/diff/git-diff-encoding'
import { findTaskFolderGitMemberForPath } from '../../../../../shared/project/task-folder/task-folder-git-member-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  observeExternalReadError as noteExtErr,
  observeExternalReadSuccess as noteExtOk
} from './editor-external-read-telemetry'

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
        settings?.diffGuessFileEncoding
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
            getGitDiffEncodingOptions(current?.diffFileEncoding, current?.diffGuessFileEncoding)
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
            // A tab of a nested repository names the repository to git; its own file path is what
            // remains after the repository directory, and `relativePath` stays workspace-relative.
            const repoPath = file.repoPath?.replace(/\/+$/, '') || undefined
            const diffFilePath =
              repoPath && file.relativePath.startsWith(`${repoPath}/`)
                ? file.relativePath.slice(repoPath.length + 1)
                : file.relativePath
            // The staged read runs inside the repository, so its old path takes the same
            // repository-relative form as its file path. A commit's `branchOldPath` already names
            // the repository-relative path (it comes from the commit's own diff), and the branch
            // diff runs in the workspace root: both keep `branchOldPath` as recorded.
            const diffOldPath =
              repoPath && file.branchOldPath?.startsWith(`${repoPath}/`)
                ? file.branchOldPath.slice(repoPath.length + 1)
                : file.branchOldPath
            const branchCompare =
              file.branchCompare?.baseOid &&
              file.branchCompare.headOid &&
              file.branchCompare.mergeBase
                ? file.branchCompare
                : null
            const commitCompare = file.commitCompare?.commitOid ? file.commitCompare : null
            const state = useAppStore.getState()
            const { connectionId, target: fileTarget } = getEditorFileReadContext(
              state,
              file,
              worktreePath
            )
            // Why: a Task Folder tab's path is relative to the folder root; Git must run in the member repo holding it.
            const taskFolderMember =
              fileTarget.kind === 'local'
                ? findTaskFolderGitMemberForPath(
                    findWorktreeById(state, file.worktreeId, LOCAL_EXECUTION_HOST_ID)
                      ?.taskFolderMembers,
                    file.filePath
                  )
                : null
            // 成员目录已是读取基准，仓库与文件都只保留相对此基准的剩余路径。
            const memberPrefix = taskFolderMember
              ? file.relativePath.slice(0, -taskFolderMember.relativePath.length)
              : ''
            const worktreeRepoPath =
              memberPrefix && repoPath?.startsWith(memberPrefix)
                ? repoPath.slice(memberPrefix.length)
                : taskFolderMember
                  ? undefined
                  : repoPath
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
                          filePath: diffFilePath,
                          oldPath: file.branchOldPath,
                          ...(repoPath ? { repoPath } : {})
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
                          worktreeId: taskFolderMember ? null : file.worktreeId,
                          worktreePath: taskFolderMember?.checkoutPath ?? worktreePath,
                          connectionId
                        },
                        {
                          filePath: repoPath
                            ? diffFilePath
                            : (taskFolderMember?.relativePath ?? diffFilePath),
                          staged: effectiveDiffSource === 'staged',
                          compareAgainstHead,
                          ...(effectiveDiffSource === 'staged' && diffOldPath
                            ? { oldPath: diffOldPath }
                            : {}),
                          ...(worktreeRepoPath ? { repoPath: worktreeRepoPath } : {})
                        },
                        taskFolderMember
                          ? { ...readOptions, taskFolderWorktreeId: file.worktreeId }
                          : readOptions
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
            setDiffContents((prev) => ({
              ...prev,
              [file.id]: { ...result, encodingKey }
            }))
            noteExtOk('diff', options, useAppStore.getState(), file.id, result, file.filePath)
            // Why: an unstaged diff saves its modified side to the working-tree file, so that side is its baseline.
            if (
              file.diffSource === 'unstaged' &&
              result.kind === 'text' &&
              result.largeDiffRenderLimit === undefined
            ) {
              stampCleanTabDiskBaseline(
                file.id,
                { content: result.modifiedContent, isBinary: false },
                result.modifiedHasUtf16Bom ? undefined : result.modifiedUtf8DiskSignature
              )
            }
          } catch (err) {
            if (!isCurrentRead()) {
              return
            }
            const liveState = useAppStore.getState()
            noteExtErr('diff', options, liveState, file.id, err, undefined, file.filePath)
            const hasDraft = liveState.editorDrafts[file.id] !== undefined
            setDiffContents((prev) => {
              const shown = prev[file.id]
              // An unsaved edit keeps the diff it was typed in; the error would replace its original side.
              if (hasDraft && shown && !shown.loadError) {
                return prev
              }
              // A poll's reload refused for a stopped WSL distro keeps the diff already shown.
              if (shown && isWslDistroNotRunningRefusal(err)) {
                return prev
              }
              const message = translate(
                'auto.components.editor.EditorPanel.diffLoadError',
                'Error loading diff: {{error}}',
                {
                  error: readIpcErrorDetail(err) ?? String(err)
                }
              )
              return {
                ...prev,
                [file.id]: {
                  kind: 'text',
                  originalContent: '',
                  modifiedContent: message,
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
