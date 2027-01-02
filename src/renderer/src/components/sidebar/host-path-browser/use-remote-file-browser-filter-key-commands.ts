import { joinHostBrowsePath } from '#shared/file-access/host-browse-paths'
import { useCallback, useRef, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react'
import {
  decideEnterAction,
  decideEscAction,
  filterEntries,
  isUnfinishedUncShare,
  parsePathInput,
  typedBrowsePath,
  type DirEntry
} from './remote-file-browser-entry-actions'
import { stepRemoteFileBrowserHighlight } from './remote-file-browser-highlight'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { FetchListing } from './use-remote-file-browser-listing'
import type { PreviewState } from './remote-file-browser-path-preview-resolver'
import type { FilesystemPathFlavor } from '#shared/file-access/filesystem-path-flavor'

type RemoteFileBrowserFilterKeyCommandsArgs = {
  loading: boolean
  filter: string
  setFilter: Dispatch<SetStateAction<string>>
  filteredEntries: DirEntry[]
  displayEntries: readonly DirEntry[]
  activeIndex: number
  moveHighlight: (index: number) => void
  listParentPath: string
  preview: PreviewState | null
  previewMatchesInput: (raw: string) => boolean
  resolvePathInput: (raw: string) => Promise<void>
  discardPreview: () => void
  resolvedPath: string
  pathFlavor: FilesystemPathFlavor
  fetchListing: FetchListing
  navigate: (dirPath: string) => void
  navigateInto: (name: string) => void
  navigateUp: () => void
  triggerFileHint: () => void
  clearFileHint: () => void
  onCancel: () => void
}

function folderArrowAction(
  e: KeyboardEvent<HTMLInputElement>,
  modified: boolean,
  loading: boolean,
  filter: string,
  preview: PreviewState | null,
  highlighted: DirEntry | undefined
): 'up' | 'open' | undefined {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') {
    return
  }
  if (modified || e.repeat || isImeOwnedKeyboardEvent(e) || loading) {
    return
  }
  const input = e.currentTarget
  if (input.value !== filter) {
    return
  }
  if (e.key === 'ArrowLeft') {
    return 'up'
  }
  if (
    highlighted?.isDirectory &&
    !preview?.loading &&
    !preview?.error &&
    input.selectionStart === input.value.length &&
    input.selectionEnd === input.value.length
  ) {
    return 'open'
  }
  return undefined
}

export function useRemoteFileBrowserFilterKeyCommands({
  loading,
  filter,
  setFilter,
  filteredEntries,
  displayEntries,
  activeIndex,
  moveHighlight,
  listParentPath,
  preview,
  previewMatchesInput,
  resolvePathInput,
  discardPreview,
  resolvedPath,
  pathFlavor,
  fetchListing,
  navigate,
  navigateInto,
  navigateUp,
  triggerFileHint,
  clearFileHint,
  onCancel
}: RemoteFileBrowserFilterKeyCommandsArgs): (e: KeyboardEvent<HTMLInputElement>) => void {
  // The newest key press; an Enter still waiting on the host is dropped by the next one.
  const keyPressRef = useRef(0)

  const openTypedPath = useCallback(
    async (input: HTMLInputElement) => {
      const keyPress = keyPressRef.current
      const raw = input.value
      const path = typedBrowsePath(raw, loading ? null : resolvedPath, pathFlavor)
      if (!path) {
        return
      }
      if (pathFlavor === 'win32' && isUnfinishedUncShare(raw)) {
        // Typing alone never lists a bare share, so its progress and errors show from here.
        await resolvePathInput(raw)
        if (!previewMatchesInput(raw)) {
          return
        }
      }
      try {
        await fetchListing(path)
      } catch {
        // Not a folder as typed; the preview lists what is there or says why not.
        return
      }
      if (keyPressRef.current === keyPress && input.isConnected && input.value === raw) {
        navigate(path)
      }
    },
    [
      fetchListing,
      loading,
      navigate,
      pathFlavor,
      previewMatchesInput,
      resolvePathInput,
      resolvedPath
    ]
  )

  return useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if (!e.repeat) {
        keyPressRef.current += 1
      }
      const modified = e.shiftKey || e.metaKey || e.ctrlKey || e.altKey
      if (
        (e.key === 'ArrowDown' || e.key === 'ArrowUp') &&
        !modified &&
        !isImeOwnedKeyboardEvent(e)
      ) {
        if (displayEntries.length > 0 && !preview?.loading) {
          e.preventDefault()
          const delta = e.key === 'ArrowDown' ? 1 : -1
          moveHighlight(stepRemoteFileBrowserHighlight(activeIndex, delta, displayEntries.length))
        }
        return
      }
      const highlighted = displayEntries[activeIndex]
      const arrow = folderArrowAction(e, modified, loading, filter, preview, highlighted)
      if (e.key === 'Enter' || arrow === 'open') {
        // Why: until the debounce resolves typed path input, the rows on screen belong to another directory.
        const pathPending =
          parsePathInput(filter, pathFlavor).mode === 'path' &&
          (!preview || !previewMatchesInput(filter))
        if (preview?.loading || pathPending) {
          if (arrow === 'open') {
            return
          }
          e.preventDefault()
          if (!e.repeat && !isImeOwnedKeyboardEvent(e)) {
            void openTypedPath(e.currentTarget)
          }
          return
        }
        if (preview?.error) {
          e.preventDefault()
          return
        }
        if (highlighted) {
          e.preventDefault()
          if (highlighted.isDirectory) {
            navigate(joinHostBrowsePath(listParentPath, highlighted.name, pathFlavor))
          } else {
            triggerFileHint()
          }
          return
        }
        if (preview) {
          const parsed = parsePathInput(filter, pathFlavor)
          // Without a trailing filter, commit the resolved preview directory itself.
          if (parsed.mode === 'path' && parsed.trailingFilter === '') {
            e.preventDefault()
            navigate(preview.resolvedPath)
            return
          }
          // Resolve the trailing filter with the same unique-folder rule as normal Enter.
          const filtered = filterEntries(preview.entries, preview.filter)
          const action = decideEnterAction(filtered)
          if (action.type === 'navigate') {
            e.preventDefault()
            navigate(joinHostBrowsePath(preview.resolvedPath, action.name, pathFlavor))
          } else if (action.type === 'fileHint') {
            e.preventDefault()
            triggerFileHint()
          } else {
            e.preventDefault()
          }
          return
        }
        // Why: while the next listing loads, filteredEntries still holds the previous directory.
        if (loading) {
          e.preventDefault()
          return
        }
        const action = decideEnterAction(filteredEntries)
        if (action.type === 'navigate') {
          e.preventDefault()
          navigateInto(action.name)
        } else if (action.type === 'fileHint') {
          e.preventDefault()
          triggerFileHint()
        }
        return
      }
      if (e.key === 'Escape') {
        const action = decideEscAction(filter)
        if (action.type === 'clearFilter') {
          e.stopPropagation()
          e.preventDefault()
          setFilter('')
          discardPreview()
          clearFileHint()
        } else {
          onCancel()
        }
      }
      if (
        (e.key === 'Backspace' || arrow === 'up') &&
        filter === '' &&
        !preview &&
        resolvedPath !== '/'
      ) {
        e.preventDefault()
        navigateUp()
      }
    },
    [
      loading,
      filter,
      filteredEntries,
      displayEntries,
      activeIndex,
      moveHighlight,
      listParentPath,
      preview,
      previewMatchesInput,
      openTypedPath,
      navigate,
      navigateInto,
      navigateUp,
      resolvedPath,
      triggerFileHint,
      clearFileHint,
      onCancel,
      pathFlavor,
      setFilter,
      discardPreview
    ]
  )
}
