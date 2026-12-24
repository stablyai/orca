import type { NativeChatMediaNote } from '@/components/native-chat/media/notes/native-chat-media-notes'
import type { EditorTabViewStateOwner } from '../model-lifetime/retention/editor-view-state-cache'

type Notes = readonly NativeChatMediaNote[]
const EMPTY: Notes = []
const byFile = new Map<string, Map<string, Notes>>()

export function readVideoTabNotes({ fileId, tabId }: EditorTabViewStateOwner): Notes {
  return byFile.get(fileId)?.get(tabId) ?? EMPTY
}

export function forgetVideoNotes(fileId: string, tabId?: string): void {
  const tabs = byFile.get(fileId)
  if (!tabs) {
    return
  }
  if (tabId !== undefined) {
    tabs.delete(tabId)
  }
  if (tabId === undefined || !tabs.size) {
    byFile.delete(fileId)
  }
}

export function saveVideoTabNotes({ fileId, tabId }: EditorTabViewStateOwner, notes: Notes): void {
  if (!notes.length) {
    forgetVideoNotes(fileId, tabId)
    return
  }
  const tabs = byFile.get(fileId) ?? new Map<string, Notes>()
  tabs.set(tabId, notes)
  byFile.set(fileId, tabs)
}

export function rekeyVideoTabNotes(
  rekeys: readonly { oldFileId: string; newFileId: string }[]
): void {
  if (!byFile.size) {
    return
  }
  // Collect before writing so swaps preserve both files. Split views keep their own tab IDs.
  const moved = new Map<string, Map<string, Notes>>()
  for (const { oldFileId, newFileId } of rekeys) {
    const tabs = byFile.get(oldFileId)
    if (tabs) {
      byFile.delete(oldFileId)
      const primary = tabs.get(oldFileId)
      if (primary) {
        tabs.delete(oldFileId)
        tabs.set(newFileId, primary)
      }
      moved.set(newFileId, tabs)
    }
  }
  for (const [fileId, tabs] of moved) {
    byFile.set(fileId, tabs)
  }
}

// Delivery can finish after the file was renamed, closed, or given a new draft.
export function clearDeliveredVideoNotes(snapshot: Notes): void {
  for (const [fileId, tabs] of byFile) {
    for (const [tabId, notes] of tabs) {
      if (notes === snapshot) {
        forgetVideoNotes(fileId, tabId)
        return
      }
    }
  }
}
