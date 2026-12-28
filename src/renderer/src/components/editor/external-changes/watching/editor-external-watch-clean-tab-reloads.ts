import { getOpenFilesForExternalFileChange } from '@/lib/editor/autosave/editor-autosave'
import { getRecentSelfWrite } from '@/lib/editor/external-changes/editor-self-write-registry'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import {
  scheduleDebouncedEditorExternalReload,
  scheduleSelfWriteAwareEditorExternalReload,
  type EditorExternalWatchNotification
} from './editor-external-watch-disk-verification'
import type { EditorExternalWatchTarget } from '@/lib/editor/external-changes/watching/editor-external-watch-targets'

const spellingOf = (file: OpenFile): string => normalizeRuntimePathForComparison(file.filePath)

/** Each spelling stamps its own saves, so one spelling's echo must not hold back the others. */
export function scheduleCleanTabReloads(
  target: EditorExternalWatchTarget,
  notification: EditorExternalWatchNotification,
  matching: readonly OpenFile[]
): void {
  const cleanFiles = new Map(
    matching.filter((file) => !file.isDirty).map((file) => [spellingOf(file), file])
  )
  const hasOneSpelling = new Set(matching.map(spellingOf)).size === 1
  for (const [tabSpelling, file] of cleanFiles) {
    const matches = (openFiles: OpenFile[]): OpenFile[] =>
      getOpenFilesForExternalFileChange(openFiles, notification).filter(
        (candidate) => spellingOf(candidate) === tabSpelling
      )
    const reload = hasOneSpelling
      ? notification
      : { ...notification, tabSpelling, indexedOpenFiles: { matches } }
    const recentSelfWrite = getRecentSelfWrite(file.filePath, target.runtimeEnvironmentId)
    if (recentSelfWrite) {
      scheduleSelfWriteAwareEditorExternalReload(target, reload, file, recentSelfWrite)
    } else {
      scheduleDebouncedEditorExternalReload(reload)
    }
  }
}
