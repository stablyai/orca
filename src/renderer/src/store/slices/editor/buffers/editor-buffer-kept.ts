import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { EditorBufferRecord } from './editor-buffer-record'

/** Keep dirty records/models after last-view no-prompt removal. No writer means no autosave; reopened identities join them. */
export type EditorBufferKept = {
  resourceKey?: string
  record: EditorBufferRecord
  draft: string | undefined
  /** The views that closed; their model stays alive while the record is kept. */
  viewIds: readonly string[]
  /** The removal notice offering the text back; dismissing it releases only its own records.
   *  Absent for text typed while its tab closed. */
  notice?: number
  /** Set for that late text alone: it goes with its workspace, or when a new file takes its path. */
  workspace?: KeptLateEditWorkspace
}

export type KeptLateEditWorkspace = { worktreeId: string; hostId: ExecutionHostId | null }

export type EditorBufferKeptRecords = Record<string, EditorBufferKept>

/** Closing writes carry editorBufferKeepRequest for record middleware; consume without storing it. */
export type EditorBufferKeepRequest = {
  viewIds: ReadonlySet<string>
  notice?: number
  lateEditWorkspaces?: ReadonlyMap<string, KeptLateEditWorkspace>
}

/** One write can close views two purges asked to keep. */
export function mergeEditorBufferKeepRequests(
  a: EditorBufferKeepRequest | undefined,
  b: EditorBufferKeepRequest | undefined
): EditorBufferKeepRequest | undefined {
  if (!a || !b) {
    return a ?? b
  }
  return { viewIds: new Set([...a.viewIds, ...b.viewIds]), notice: b.notice }
}

/** Drops the late text `matches` picks; text a removal notice still offers stays. */
export function dropKeptLateEdits(
  kept: EditorBufferKeptRecords,
  matches: (workspace: KeptLateEditWorkspace, recordId: string) => boolean
): EditorBufferKeptRecords {
  const entries = Object.entries(kept)
  const remaining = entries.filter(
    ([recordId, { workspace }]) => !workspace || !matches(workspace, recordId)
  )
  return remaining.length === entries.length ? kept : Object.fromEntries(remaining)
}

/** Whether `viewId` closed into a kept record, so its model must stay alive. */
export function isKeptEditorBufferView(kept: EditorBufferKeptRecords, viewId: string): boolean {
  return Object.values(kept).some((entry) => entry.viewIds.includes(viewId))
}
