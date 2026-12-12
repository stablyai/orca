import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { joinPath } from '@/lib/path'
import { DROP_STAGING_RELATIVE_DIR } from '../../../../../shared/file-import/drop-staging-ignore'
import { captureDirectSshMutationExpectation } from '@/runtime/hosts/ssh/ssh-mutation-expectation'
import { useAppStore } from '@/store/index'
import { importExternalPathsToRuntime } from '@/runtime/files/imports/runtime-file-import-client'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { showComposerDropFailureToast } from './composer-drop-failure-toast'
import { collectComposerDropResult } from './composer-drop-result'
import type { ComposerDropFailure, ComposerDropItemResult } from './composer-drop-result'
import { applyComposerNativeFileDrop } from './composer-native-file-drop'
import { useMountedRef } from '../../useMountedRef'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { ComposerModel } from '../composer-model'

type AttachmentDropStateInput = Pick<
  ComposerModel,
  | 'agentPromptRef'
  | 'cancelPromptCaretFrame'
  | 'connectionId'
  | 'promptCaretFrameRef'
  | 'promptTextareaRef'
  | 'selectedRepoPath'
  | 'selectedRepoRuntimeEnvironmentId'
  | 'setAgentPrompt'
  | 'setAttachmentPaths'
> & {
  /** The selected repo's main worktree id; null for a folder project with no worktree yet. */
  selectedWorktreeId: string | null
}

// Local drops bypass the runtime importer's skip classification.
function localDropFailure(detail: string | undefined): ComposerDropFailure {
  if (detail?.startsWith('ENOENT')) {
    return { status: 'skipped', reason: 'missing' }
  }
  if (/^(EACCES|EPERM)/.test(detail ?? '')) {
    return { status: 'skipped', reason: 'permission-denied' }
  }
  return { status: 'failed', reason: detail }
}

export function useAttachmentDropState(input: AttachmentDropStateInput) {
  const {
    agentPromptRef,
    cancelPromptCaretFrame,
    connectionId,
    promptCaretFrameRef,
    promptTextareaRef,
    selectedRepoPath,
    selectedRepoRuntimeEnvironmentId,
    selectedWorktreeId,
    setAgentPrompt,
    setAttachmentPaths
  } = input
  const mountedRef = useMountedRef()

  const addComposerAttachments = useCallback(
    (paths: string[]): void => {
      if (paths.length === 0) {
        return
      }
      setAttachmentPaths((current) => {
        const next = [...current]
        for (const pathValue of paths) {
          if (!next.includes(pathValue)) {
            next.push(pathValue)
          }
        }
        return next
      })
    },
    [setAttachmentPaths]
  )

  const insertComposerFolderPaths = useCallback(
    (folderPaths: string[]): void => {
      if (folderPaths.length === 0) {
        return
      }
      // OS selections can repeat a folder through parent+child items; deduplicate within each drop.
      const uniqueFolderPaths = Array.from(new Set(folderPaths))
      // Quote shell metacharacters so dropped paths remain one terminal token; keep simple paths unquoted.
      const formatPath = (p: string): string => {
        if (/[\s"'$`\\()[\]{}*?!;&|<>#~]/.test(p)) {
          return `"${p.replace(/(["\\$`])/g, '\\$1')}"`
        }
        return p
      }
      const insertion = uniqueFolderPaths.map(formatPath).join(' ')
      const textarea = promptTextareaRef.current
      // Compute insertion/caret outside state updaters, which Strict Mode can invoke twice.
      const current = agentPromptRef.current
      const selStart = textarea?.selectionStart ?? current.length
      const selEnd = textarea?.selectionEnd ?? current.length
      const before = current.slice(0, selStart)
      const after = current.slice(selEnd)
      // Separate dropped paths from adjoining text so they cannot merge into a word.
      const needsLeadingSpace = before.length > 0 && !/\s$/.test(before)
      const needsTrailingSpace = after.length > 0 && !/^\s/.test(after)
      const padded = `${needsLeadingSpace ? ' ' : ''}${insertion}${needsTrailingSpace ? ' ' : ''}`
      const caret = before.length + padded.length
      if (textarea) {
        cancelPromptCaretFrame()
        promptCaretFrameRef.current = requestAnimationFrame(() => {
          promptCaretFrameRef.current = null
          if (promptTextareaRef.current !== textarea || !textarea.isConnected) {
            return
          }
          textarea.focus()
          textarea.setSelectionRange(caret, caret)
        })
      }
      // Write the precomputed value directly so Strict Mode replay cannot repeat insertion work.
      setAgentPrompt(before + padded + after)
    },
    [cancelPromptCaretFrame, agentPromptRef, promptCaretFrameRef, promptTextareaRef, setAgentPrompt]
  )

  const uploadComposerPaths = useCallback(
    async (
      sourcePaths: string[],
      targetEnvironmentId = selectedRepoRuntimeEnvironmentId,
      targetConnectionId: string | null | undefined = connectionId,
      targetRepoPath: string | null | undefined = selectedRepoPath,
      targetWorktreeId: string | null | undefined = selectedWorktreeId,
      canReportFailure: () => boolean = () => true
    ): Promise<{ filePaths: string[]; folderPaths: string[] } | null> => {
      // The selected repo's host, not the focused server.
      const targetRuntimeEnvironmentId = targetEnvironmentId?.trim() || null
      if (!targetRuntimeEnvironmentId && !targetConnectionId) {
        return null
      }
      if (!targetRepoPath) {
        if (canReportFailure()) {
          toast.error(
            translate(
              'auto.hooks.useComposerState.3db83fc58a',
              'No project path is available on this host for attachments.'
            )
          )
        }
        return { filePaths: [], folderPaths: [] }
      }
      const destinationDir = joinPath(targetRepoPath, DROP_STAGING_RELATIVE_DIR)
      const sshExpectation = targetConnectionId
        ? captureDirectSshMutationExpectation(
            useAppStore.getState(),
            targetConnectionId,
            targetRuntimeEnvironmentId
          )
        : {
            expectedExecutionHostId: 'local' as const,
            expectedSshTargetId: undefined,
            expectedSshConnectionGeneration: undefined
          }
      const assertCurrent = targetConnectionId
        ? () => {
            const current = captureDirectSshMutationExpectation(
              useAppStore.getState(),
              targetConnectionId,
              targetRuntimeEnvironmentId
            )
            if (
              current.expectedSshTargetId !== sshExpectation.expectedSshTargetId ||
              current.expectedSshConnectionGeneration !==
                sshExpectation.expectedSshConnectionGeneration
            ) {
              throw new Error('Attachment upload host changed; retry the upload.')
            }
          }
        : undefined
      const { results } = await importExternalPathsToRuntime(
        {
          target: runtimeTargetForOwnerEnvironment(targetRuntimeEnvironmentId),
          worktreeId: targetWorktreeId ?? targetRepoPath,
          worktreePath: targetRepoPath,
          connectionId: targetConnectionId ?? undefined,
          ...sshExpectation
        },
        sourcePaths,
        destinationDir,
        { ensureDestinationDir: true, assertCurrent, nameExtensionlessImages: true }
      )
      const uploadResult = collectComposerDropResult(results)
      if (uploadResult.failureCount > 0 && canReportFailure()) {
        showComposerDropFailureToast({
          failureCount: uploadResult.failureCount,
          total: sourcePaths.length,
          commonFailure: uploadResult.commonFailure
        })
      }
      return { filePaths: uploadResult.filePaths, folderPaths: uploadResult.folderPaths }
    },
    [connectionId, selectedRepoPath, selectedRepoRuntimeEnvironmentId, selectedWorktreeId]
  )

  const handleAddAttachment = useCallback(async (): Promise<void> => {
    try {
      const selectedPath = await window.api.shell.pickAttachment()
      if (!selectedPath) {
        return
      }
      const uploaded = await uploadComposerPaths([selectedPath])
      if (uploaded) {
        addComposerAttachments(uploaded.filePaths)
        insertComposerFolderPaths(uploaded.folderPaths)
        return
      }
      addComposerAttachments([selectedPath])
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : translate(
              'auto.hooks.useComposerState.addAttachmentFailed',
              'Failed to add attachment.'
            )
      toast.error(message)
    }
  }, [addComposerAttachments, insertComposerFolderPaths, uploadComposerPaths])

  const applyLocalComposerDrop = useCallback(
    async (paths: string[], canApply: () => boolean = () => true): Promise<void> => {
      const results: ComposerDropItemResult[] = []
      for (const filePath of paths) {
        if (!mountedRef.current) {
          return
        }
        try {
          const stat = await window.api.fs.stat({ filePath, access: userNamedFileAccess() })
          results.push({
            status: 'imported',
            destPath: filePath,
            kind: stat.isDirectory ? 'directory' : 'file'
          })
        } catch (error) {
          results.push(localDropFailure(readIpcErrorMessage(error)))
        }
      }

      if (!mountedRef.current || !canApply()) {
        return
      }
      const dropResult = collectComposerDropResult(results)
      addComposerAttachments(dropResult.filePaths)
      insertComposerFolderPaths(dropResult.folderPaths)
      if (dropResult.failureCount > 0) {
        showComposerDropFailureToast({
          failureCount: dropResult.failureCount,
          total: paths.length,
          commonFailure: dropResult.commonFailure
        })
      }
    },
    [addComposerAttachments, insertComposerFolderPaths, mountedRef]
  )

  const applyNativeDrop = useCallback(
    (paths: string[], isCurrentOwner: () => boolean): Promise<void> => {
      return applyComposerNativeFileDrop({
        paths,
        isCurrentOwner,
        uploadPaths: (sourcePaths) =>
          uploadComposerPaths(
            sourcePaths,
            selectedRepoRuntimeEnvironmentId,
            connectionId,
            selectedRepoPath,
            selectedWorktreeId,
            isCurrentOwner
          ),
        applyLocalPaths: applyLocalComposerDrop,
        addAttachments: addComposerAttachments,
        insertFolderPaths: insertComposerFolderPaths,
        onError: (error) =>
          toast.error(
            error instanceof Error
              ? error.message
              : translate('components.toastFallbacks.filesDropFailed', 'Failed to drop files.')
          )
      })
    },
    [
      addComposerAttachments,
      applyLocalComposerDrop,
      connectionId,
      insertComposerFolderPaths,
      selectedRepoPath,
      selectedRepoRuntimeEnvironmentId,
      selectedWorktreeId,
      uploadComposerPaths
    ]
  )

  return {
    addComposerAttachments,
    insertComposerFolderPaths,
    uploadComposerPaths,
    handleAddAttachment,
    applyLocalComposerDrop,
    applyNativeDrop
  }
}
