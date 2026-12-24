import { useCallback, useLayoutEffect, useRef } from 'react'
import type { Editor } from '@tiptap/react'
import { toast } from 'sonner'
import { insertRichMarkdownImageFromPath } from './rich-markdown-image-insert'
import { showRichMarkdownImageInsertionCanceled } from './rich-markdown-image-insertion-feedback'
import {
  captureRichMarkdownImageInsertionTarget,
  type RichMarkdownImageInsertionTarget
} from './rich-markdown-image-insertion-target'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error-message'

export function useLocalImagePick(
  editor: Editor | null,
  filePath: string,
  worktreeId: string | null,
  runtimeEnvironmentId?: string | null
): () => Promise<void> {
  const pendingTargetsRef = useRef(new Set<RichMarkdownImageInsertionTarget>())
  useLayoutEffect(() => {
    const pendingTargets = pendingTargetsRef.current
    return () => {
      pendingTargets.forEach((target) => target.dispose())
      pendingTargets.clear()
    }
  }, [editor, filePath, runtimeEnvironmentId, worktreeId])

  return useCallback(async () => {
    if (!editor) {
      return
    }
    const target = captureRichMarkdownImageInsertionTarget(editor)
    if (!target) {
      return
    }
    pendingTargetsRef.current.add(target)
    await runWithFinally(
      async () => {
        try {
          const srcPath = await window.api.shell.pickImage()
          if (!srcPath) {
            return
          }
          if (!target.getRange()) {
            showRichMarkdownImageInsertionCanceled()
            return
          }
          await insertRichMarkdownImageFromPath({
            editor,
            filePath,
            sourcePath: srcPath,
            worktreeId,
            runtimeEnvironmentId,
            getInsertionRange: target.getRange
          })
        } catch (err) {
          toast.error(
            extractIpcErrorMessage(
              err,
              translate(
                'auto.components.editor.useLocalImagePick.175cb8b8ce',
                'Failed to insert image.'
              )
            )
          )
        }
      },
      () => {
        target.dispose()
        pendingTargetsRef.current.delete(target)
      }
    )
  }, [editor, filePath, runtimeEnvironmentId, worktreeId])
}
