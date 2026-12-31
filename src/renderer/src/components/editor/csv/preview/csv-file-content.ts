import type { RuntimeFileReadArgs } from '@/runtime/files/runtime-file-client-types'
import { readEditorRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import {
  statRuntimeReadTarget,
  type RuntimeFileSnapshot
} from '@/runtime/files/reads/runtime-file-range-client'
import type { FileContent } from '../../loading/editor-panel-content-types'

import { CSV_PAGED_PREVIEW_BYTES } from '@/lib/editor/csv/csv-file-limits'

export type CsvFilePreview = { readArgs: RuntimeFileReadArgs; snapshot: RuntimeFileSnapshot }

// Why ctime: mtime-preserving rewrites (cp -p, rsync -t, tar x) still move it; a false mismatch costs one rebuild.
export function isSameFileSnapshot(a: RuntimeFileSnapshot, b: RuntimeFileSnapshot): boolean {
  return a.size === b.size && a.mtime === b.mtime && a.ctime === b.ctime
}

// Why: a reload must rebuild a failed preview, since the viewer only restarts on a new object.
const failedCsvPreviews = new WeakSet<CsvFilePreview>()
export function markCsvPreviewFailed(preview: CsvFilePreview): void {
  failedCsvPreviews.add(preview)
}
export function clearCsvPreviewFailed(preview: CsvFilePreview): void {
  failedCsvPreviews.delete(preview)
}

// Why wake is not route: only the first load of a shown tab carries it.
function csvReadRouteKey({ wakeWslDistro: _wake, ...route }: RuntimeFileReadArgs): string {
  return JSON.stringify(route)
}

// Why: watcher overflows reload unchanged files; a new preview object re-reads and re-indexes it all.
export function keepShownCsvPreview(
  shown: FileContent | undefined,
  loaded: FileContent
): FileContent {
  const preview = shown?.csvPreview
  return preview &&
    loaded.csvPreview &&
    !failedCsvPreviews.has(preview) &&
    isSameFileSnapshot(preview.snapshot, loaded.csvPreview.snapshot) &&
    csvReadRouteKey(preview.readArgs) === csvReadRouteKey(loaded.csvPreview.readArgs)
    ? { ...loaded, csvPreview: preview }
    : loaded
}

export async function readEditorCsvFileContent(
  args: RuntimeFileReadArgs,
  allowPagedPreview = true
): Promise<FileContent> {
  // Why: a granted file opens whole, since older hosts cannot stat it for a paged preview.
  if (allowPagedPreview && !args.terminalArtifactGrantId && /\.(csv|tsv)$/i.test(args.filePath)) {
    const snapshot = await statRuntimeReadTarget(args)
    if (!snapshot.isDirectory && snapshot.size >= CSV_PAGED_PREVIEW_BYTES) {
      return { content: '', isBinary: false, csvPreview: { readArgs: args, snapshot } }
    }
  }
  return readEditorRuntimeFileContent(args)
}
