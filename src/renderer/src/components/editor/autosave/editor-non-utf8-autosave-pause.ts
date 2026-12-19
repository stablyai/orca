import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import {
  getSshTargetIdForExecutionHost,
  normalizeHostPart
} from '../../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison as normalizeAbsolutePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

type PausedFile = Pick<
  OpenFile,
  'filePath' | 'runtimeEnvironmentId' | 'operationProvenance' | 'externalSshTargetId'
>

// Why: autosave must not convert a non-UTF-8 file unasked; a confirmed explicit save lifts the pause.
const pausedFiles = new Set<string>()

function pauseKey(file: PausedFile): string {
  const generation = file.operationProvenance?.generation
  const hostId = generation?.authority?.at ?? generation?.route.executionHostId
  const environmentId = generation
    ? generation.route.runtimeEnvironmentId
    : normalizeHostPart(file.runtimeEnvironmentId)
  const sshTargetId = hostId
    ? getSshTargetIdForExecutionHost(hostId)
    : normalizeHostPart(file.externalSshTargetId)
  return JSON.stringify([
    environmentId,
    sshTargetId,
    normalizeAbsolutePathForComparison(file.filePath)
  ])
}

export function isAutosavePausedForNonUtf8File(file: PausedFile): boolean {
  return pausedFiles.size > 0 && pausedFiles.has(pauseKey(file))
}

/** Tells the user once per pause, so a refused autosave never repeats as a loop of notices. */
export function pauseAutosaveForNonUtf8File(file: PausedFile): void {
  const key = pauseKey(file)
  if (pausedFiles.has(key)) {
    return
  }
  pausedFiles.add(key)
  toast.warning(
    translate(
      'auto.components.editor.editor.save.notUtf8.notice',
      "Autosave is paused for {{name}} because it isn't UTF-8 text. Saving it yourself rewrites it as UTF-8 and replaces any characters that aren't valid UTF-8.",
      { name: basename(file.filePath) }
    )
  )
}

export function resumeAutosaveForNonUtf8File(file: PausedFile): void {
  pausedFiles.delete(pauseKey(file))
}

/** Close, reload or discard ends paused edits; later edits must ask the host again. */
export function releaseNonUtf8PausesWithoutDirtyTab(
  openFiles: readonly (PausedFile & Pick<OpenFile, 'isDirty'>)[]
): void {
  if (pausedFiles.size === 0) {
    return
  }
  const dirty = new Set(openFiles.filter((file) => file.isDirty).map(pauseKey))
  for (const key of pausedFiles) {
    if (!dirty.has(key)) {
      pausedFiles.delete(key)
    }
  }
}

export function __clearNonUtf8AutosavePausesForTests(): void {
  pausedFiles.clear()
}
