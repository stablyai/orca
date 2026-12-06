import type { EditorFileDropDestination } from './editor-file-drop-destination'
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import {
  createOsFileDropSequence,
  useOsFileDropOwner,
  type OsFileDropSequence
} from '@/lib/files/drop/use-os-file-drop-owner'
import {
  hasWorkspaceFileDragType,
  readWorkspaceFileDragPaths,
  readWorkspaceFileDragSource,
  getWorkspaceFileDragRejectionMessage
} from '@/lib/files/drop/workspace-file-drag'
import { fileOwnerUnresolvedMessage } from '@/lib/files/access/file-owner-runtime-target'
import { getNativeFileDropRejectionMessage } from '@/lib/files/drop/native-file-drop-rejection-message'
import { captureEditorFileDropOpen, editorGroupStillExists } from './editor-dropped-file-open'
import { openFileExplorerHtmlPreviewDrops } from '../../right-sidebar/file-explorer/mutations/file-explorer-html-preview-open'

type GroupSequenceEntry = { sequence: OsFileDropSequence; owners: number }

// The tab strip and editor area are sibling roots of one group and render in different trees.
const groupSequences = new Map<string, GroupSequenceEntry>()

function groupSequenceEntry(key: string): GroupSequenceEntry {
  const existing = groupSequences.get(key)
  if (existing) {
    return existing
  }
  const entry = { sequence: createOsFileDropSequence(), owners: 0 }
  groupSequences.set(key, entry)
  return entry
}

function useEditorGroupFileDropSequence(key: string): OsFileDropSequence {
  useLayoutEffect(() => {
    const entry = groupSequenceEntry(key)
    entry.owners += 1
    return () => {
      entry.owners -= 1
      // Why: wait for queued drops, so a root remounting in the same commit keeps their order.
      void entry.sequence.deliveryTail.then(() => {
        if (entry.owners === 0 && groupSequences.get(key) === entry) {
          groupSequences.delete(key)
        }
      })
    }
  }, [key])
  // Resolved when a drop queues, never during render.
  return useMemo(
    () => ({
      get deliveryTail() {
        return groupSequenceEntry(key).sequence.deliveryTail
      },
      set deliveryTail(tail: Promise<void>) {
        groupSequenceEntry(key).sequence.deliveryTail = tail
      }
    }),
    [key]
  )
}

export function useEditorGroupFileDropOwner({
  worktreeId,
  groupId
}: EditorFileDropDestination): (root: HTMLElement | null) => void {
  const rootRef = useRef<HTMLElement | null>(null)
  const detachWorkspaceOwner = useRef<(() => void) | null>(null)
  const sequence = useEditorGroupFileDropSequence(`${worktreeId}\0${groupId ?? ''}`)
  const attachOsOwner = useOsFileDropOwner(rootRef, {
    consumer: 'main-reader',
    sequence,
    captureDestination: () => captureEditorFileDropOpen({ worktreeId, groupId }),
    // Why: switching to a terminal tab unmounts the editor area; the open step checks the group.
    isDestinationLive: () => editorGroupStillExists({ worktreeId, groupId }),
    onDrop: async (prepared, { destination }) => {
      for (const failure of prepared.failures) {
        const message = getNativeFileDropRejectionMessage(failure)
        toast.error(message.title, { description: message.description })
      }
      await destination?.(prepared.paths)
    }
  })
  return useCallback(
    (root: HTMLElement | null) => {
      detachWorkspaceOwner.current?.()
      detachWorkspaceOwner.current = null
      attachOsOwner(root)
      if (!root) {
        return
      }
      const claimWorkspaceDrag = (event: DragEvent): boolean => {
        if (!event.dataTransfer || !hasWorkspaceFileDragType(event.dataTransfer)) {
          return false
        }
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'copy'
        return true
      }
      const onDrop = (event: DragEvent): void => {
        if (!claimWorkspaceDrag(event) || !event.dataTransfer) {
          return
        }
        const result = readWorkspaceFileDragPaths(event.dataTransfer, {
          collapseDescendantsForMove: false
        })
        if (result.status === 'rejected') {
          toast.error(getWorkspaceFileDragRejectionMessage(result.reason))
          return
        }
        const source = readWorkspaceFileDragSource(event.dataTransfer)
        if (!source) {
          toast.error(fileOwnerUnresolvedMessage())
          return
        }
        const open = captureEditorFileDropOpen({ worktreeId, groupId }, source)
        sequence.deliveryTail = sequence.deliveryTail
          // File Explorer HTML rows follow the Default HTML view and open as pages in this pane.
          .then(() =>
            open(
              openFileExplorerHtmlPreviewDrops(worktreeId, groupId, result.paths, (paths) => {
                void open(paths)
              })
            )
          )
          .catch((error: unknown) => console.error('Workspace file drop failed', error))
      }
      root.addEventListener('dragover', claimWorkspaceDrag, true)
      root.addEventListener('drop', onDrop, true)
      detachWorkspaceOwner.current = () => {
        root.removeEventListener('dragover', claimWorkspaceDrag, true)
        root.removeEventListener('drop', onDrop, true)
      }
    },
    [attachOsOwner, worktreeId, groupId, sequence]
  )
}
