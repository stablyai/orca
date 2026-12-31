import { withFoldHistory, type ArrivingFolds } from './bot-folder-clicks'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { serializeFolderLayout, type FolderLayout } from './bot-sidebar-folders'

let confirmedLayout: string | null | undefined
let failedLayout: string | null | undefined
let arrivalBatch: { raw: string; times: Map<string, number> } | undefined

export function confirmFolderMirror(raw: string | null): void {
  confirmedLayout = raw
  if (arrivalBatch?.raw === raw && raw !== failedLayout) {
    arrivalBatch = undefined
  }
}

export function rejectFolderMirror(raw: string | null): void {
  // A rejected preview of a confirmed layout isn't a failed save. Keep real failures across retries.
  if (raw !== confirmedLayout) {
    failedLayout = raw
  }
}

export function saveFolderChanges(
  raw: string | null,
  before: FolderLayout,
  edited: FolderLayout,
  foldedAt: number | ArrivingFolds | undefined,
  queued: boolean,
  publishing: boolean
) {
  const committedAt = performance.timeOrigin + performance.now()
  const overtaken = publishing && raw !== confirmedLayout
  const unconfirmed = raw === failedLayout || overtaken
  const next = withFoldHistory(
    raw,
    before,
    edited,
    foldedAt,
    committedAt,
    // A preview of an already confirmed layout needn't displace a real lock wait.
    queued || overtaken,
    unconfirmed ? (arrivalBatch?.raw === raw ? arrivalBatch.times : 'pending') : undefined
  )
  if (next.folders.length || next.loose.length) {
    const saved = serializeFolderLayout(next)
    localStorage.setItem(BOT_FOLDER_KEY, saved)
    // The arrival queue is mutable and is drained as soon as this write succeeds.
    arrivalBatch =
      typeof foldedAt === 'object'
        ? {
            raw: saved,
            times: new Map(
              Array.from(foldedAt, ([id, fold]) => [id, fold.arrivedAt ?? committedAt])
            )
          }
        : undefined
  } else {
    localStorage.removeItem(BOT_FOLDER_KEY)
    arrivalBatch = undefined
  }
  failedLayout = undefined
  return next
}
