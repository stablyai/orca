import type { FileWatchSnapshot } from '../../../../../../shared/file-watch/file-watch-types'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'
import { subscribeEditorRuntimeFileWatch } from './editor-runtime-file-watch'

/** The workspace on a paired host that holds a file shown in another one; the host watches only workspaces. */
export type HostFileHolder = EditorExternalWatchTarget & { runtimeEnvironmentId: string }

/** Null when the host gave no certain answer. */
async function lookAtHostFile(
  holder: HostFileHolder,
  filePath: string
): Promise<FileWatchSnapshot | null> {
  const context = {
    ...holder,
    target: runtimeTargetForOwnerEnvironment(holder.runtimeEnvironmentId)
  }
  try {
    const { size, mtime } = await statRuntimePath(context, filePath)
    return { state: 'bound', identity: '', stamp: `${size}:${mtime}` }
  } catch {
    // Why: a refused stat may only mean a lost workspace; a per-path ENOENT proves the file is gone.
    const rows = await runtimePathsExist(context, [filePath], undefined, {
      codedAbsenceOnly: true
    }).catch(() => [])
    return rows[0] && 'exists' in rows[0] && !rows[0].exists ? { state: 'missing' } : null
  }
}

/**
 * Watches one file through its holder's workspace watch. `changed` is set when the host reported the
 * file itself; a look at the start, at each watcher install and after a gap only reports what is there.
 */
export function watchHostFile(
  holder: HostFileHolder,
  filePath: string,
  onLook: (snapshot: FileWatchSnapshot, changed: boolean) => void
): () => void {
  const fileKey = normalizeRuntimePathForComparison(filePath)
  let stopped = false
  let looking = false
  let lookAgain = false
  let changed = false
  const look = async (): Promise<void> => {
    lookAgain = true
    if (looking) {
      return
    }
    looking = true
    while (lookAgain && !stopped) {
      lookAgain = false
      const reported = changed
      changed = false
      const snapshot = await lookAtHostFile(holder, filePath)
      if (!snapshot) {
        // Why: the look after reconnecting must still count as the reported change.
        changed ||= reported
      } else if (!stopped) {
        onLook(snapshot, reported)
      }
    }
    looking = false
  }
  const stop = subscribeEditorRuntimeFileWatch(
    holder,
    ({ events }) => {
      let needsLook = false
      for (const event of events) {
        const key = normalizeRuntimePathForComparison(event.absolutePath)
        if (key === fileKey && event.kind !== 'overflow') {
          changed = needsLook = true
          break
        }
        // A folder above the file that goes or comes back reports only its own path.
        needsLook ||=
          event.kind === 'overflow' || (event.kind !== 'update' && fileKey.startsWith(`${key}/`))
      }
      if (needsLook) {
        void look()
      }
    },
    (error) =>
      console.warn('[filesystem-watch] failed to watch a file on its host', errorMessage(error)),
    () => void look()
  )
  void look()
  return () => {
    stopped = true
    stop()
  }
}
