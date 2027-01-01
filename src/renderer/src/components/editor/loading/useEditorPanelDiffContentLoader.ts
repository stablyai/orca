import { nextModifiedModelKey } from '../diff/monaco-view/diff-modified-model-key'
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { diffIdentitySource } from '@/store/slices/editor/file-ids/editor-file-ids'
import {
  buildPullRequestDiffTabKey,
  resolvePullRequestDiffSourceContext
} from '@/store/slices/editor/git/pull-request-diff-identity'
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
import {
  isWslDistroNotRunningRefusal,
  wslBridgeOfflineRefusal,
  wslNotRunningRefusalDistro
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { runWithFinally } from '@/lib/run-with-finally'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { getGitDiffEncodingOptions, gitDiffEncodingKey } from '#shared/git/diff/git-diff-encoding'
import { findTaskFolderGitMemberForPath } from '#shared/project/task-folder/task-folder-git-member-path'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  observeExternalReadError as noteExtErr,
  observeExternalReadSuccess as noteExtOk
} from './editor-external-read-telemetry'
import { loadPullRequestEditorDiffContent } from './pull-request-diff-content-loader'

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
  const pullRequest =
    file.diffSource === 'pull-request' && file.pullRequestDiff
      ? `${buildPullRequestDiffTabKey(file.pullRequestDiff)}::${file.pullRequestDiff.fileStatus}::${file.pullRequestDiff.oldPath ?? file.branchOldPath ?? ''}::${file.pullRequestDiff.isBinary ? 'binary' : 'text'}`
      : ''
  const source = diffIdentitySource(file.diffSource, file.stagedInSubmodule)
  return `${connectionId ?? ''}::${source ?? ''}::${compareAgainstHead ? 'head' : 'default'}::${file.filePath}::${file.branchOldPath ?? ''}::${branch}::${commit}::${pullRequest}`
}

function buildDiffContentRead({
  file,
  effectiveDiffSource,
  compareAgainstHead,
  wake,
  encoding,
  encodingKey
}: {
  file: OpenFile
  effectiveDiffSource: OpenFile['diffSource']
  compareAgainstHead: boolean
  wake: { wakeWslDistro?: boolean } | undefined
  encoding: ReturnType<typeof getGitDiffEncodingOptions>
  encodingKey: string
}): { key: string; start: () => Promise<DiffContent> } {
  const keySuffix = `${wake ? '::wake' : ''}::${encodingKey}`
  if (effectiveDiffSource === 'pull-request') {
    const resolvedSource = file.pullRequestDiff
      ? resolvePullRequestDiffSourceContext({
          pullRequest: file.pullRequestDiff,
          owner: file,
          repos:
            file.pullRequestDiff.sourceContext == null ? useAppStore.getState().repos : undefined
        })
      : undefined
    const scopedFile =
      file.pullRequestDiff && resolvedSource !== file.pullRequestDiff.sourceContext
        ? { ...file, pullRequestDiff: { ...file.pullRequestDiff, sourceContext: resolvedSource } }
        : file
    const ownerScope =
      resolvedSource?.hostId ??
      file.operationProvenance?.generation.route.executionHostId ??
      (file.externalSshTargetId
        ? toSshExecutionHostId(file.externalSshTargetId)
        : file.runtimeEnvironmentId) ??
      undefined
    return {
      key: `${inFlightDiffKey({ ...scopedFile, diffSource: effectiveDiffSource }, ownerScope, false)}${keySuffix}`,
      start: () => loadPullRequestEditorDiffContent(scopedFile, wake)
    }
  }
  const worktreePath = file.filePath.slice(0, file.filePath.length - file.relativePath.length - 1)
  const state = useAppStore.getState()
  const { connectionId, target: fileTarget } = getEditorFileReadContext(state, file, worktreePath)
  // Why: a Task Folder tab's path is relative to the folder root; Git must run in the member repo holding it.
  const taskFolderMember =
    fileTarget.kind === 'local'
      ? findTaskFolderGitMemberForPath(
          findWorktreeById(state, file.worktreeId, LOCAL_EXECUTION_HOST_ID)?.taskFolderMembers,
          file.filePath
        )
      : null
  const gitScope = getRuntimeGitScope(fileTarget, connectionId)
  const readOptions = { ...wake, encoding }
  const key = `${inFlightDiffKey(
    { ...file, diffSource: effectiveDiffSource },
    gitScope ?? undefined,
    compareAgainstHead
  )}${keySuffix}`
  const start = (): Promise<DiffContent> => {
    if (effectiveDiffSource === 'commit') {
      const commitCompare = file.commitCompare?.commitOid ? file.commitCompare : null
      return commitCompare
        ? getRuntimeGitCommitDiff(
            { target: fileTarget, worktreeId: file.worktreeId, worktreePath, connectionId },
            {
              commitOid: commitCompare.commitOid,
              parentOid: commitCompare.parentOid,
              filePath: file.relativePath,
              oldPath: file.branchOldPath
            },
            readOptions
          )
        : Promise.reject(new Error('Missing commit comparison for diff tab.'))
    }
    const branchCompare =
      file.branchCompare?.baseOid && file.branchCompare.headOid && file.branchCompare.mergeBase
        ? file.branchCompare
        : null
    if (effectiveDiffSource === 'branch' && branchCompare) {
      return getRuntimeGitBranchDiff(
        { target: fileTarget, worktreeId: file.worktreeId, worktreePath, connectionId },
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
    }
    return getRuntimeGitDiff(
      {
        target: fileTarget,
        worktreeId: taskFolderMember ? null : file.worktreeId,
        worktreePath: taskFolderMember?.checkoutPath ?? worktreePath,
        connectionId
      },
      {
        filePath: taskFolderMember?.relativePath ?? file.relativePath,
        staged: effectiveDiffSource === 'staged',
        stagedInSubmodule: effectiveDiffSource === 'staged' ? file.stagedInSubmodule : undefined,
        compareAgainstHead,
        ...(!compareAgainstHead && file.branchOldPath ? { oldPath: file.branchOldPath } : {})
      },
      taskFolderMember ? { ...readOptions, taskFolderWorktreeId: file.worktreeId } : readOptions
    )
  }
  return { key, start }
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
            const effectiveDiffSource: typeof file.diffSource =
              file.mode === 'edit' ? 'unstaged' : file.diffSource
            const compareAgainstHead = file.mode === 'edit'
            const wake = options?.wakeWslDistro ? { wakeWslDistro: true } : undefined
            // A background reload must not join (and inherit the refusal of) a wake, or vice versa.
            const { key, start } = buildDiffContentRead({
              file,
              effectiveDiffSource,
              compareAgainstHead,
              wake,
              encoding,
              encodingKey
            })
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
              const promise = start()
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
              [file.id]: {
                ...result,
                encodingKey,
                modifiedModelKey: nextModifiedModelKey(prev[file.id], result.modifiedContent)
              }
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
              const refusedByStoppedDistro = wslNotRunningRefusalDistro(err)
              return {
                ...prev,
                [file.id]: {
                  kind: 'text',
                  originalContent: '',
                  modifiedContent: message,
                  loadError: message,
                  ...(wslBridgeOfflineRefusal(err) ? { refusedOffline: true as const } : {}),
                  ...(refusedByStoppedDistro ? { refusedByStoppedDistro } : {}),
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
