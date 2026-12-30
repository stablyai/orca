import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { FileExplorerOperationRoute } from '@/lib/files/explorer/file-explorer-operation-owner'
import { isPosixAbsolutePath } from '#shared/file-access/cross-platform-path'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import { runtimePathExists } from '@/runtime/files/metadata/runtime-file-metadata-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { translate } from '@/i18n/i18n'
import { createListedDeletionPathMatcher } from './file-explorer-batch-deletion'
import { isPathEqualOrDescendant } from '../navigation/file-explorer-paths'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  requestEditorFileSave,
  requestEditorSaveQuiesce
} from '@/lib/editor/autosave/editor-autosave'

export function getFileExplorerDeletionEditors(
  state: AppState,
  deletedPath: string,
  route: FileExplorerOperationRoute
): OpenFile[] {
  return state.openFiles.filter((file) => {
    if (!isPathEqualOrDescendant(file.filePath, deletedPath)) {
      return false
    }
    try {
      const owner = getEditorFileOperationContext(state, file, null)
      // Identical paths on different hosts must not trigger another editor's save or close.
      return (
        runtimeTargetEnvironmentId(owner.target) === runtimeTargetEnvironmentId(route.target) &&
        owner.expectedExecutionHostId === route.expectedExecutionHostId &&
        owner.connectionId === route.connectionId
      )
    } catch {
      // Unverifiable editor ownership cannot authorize a save or close.
      return false
    }
  })
}

const ambiguousEditorPath = () =>
  new Error(
    translate(
      'components.toastFallbacks.deleteAmbiguousEditorPath',
      'Cannot confirm which editor belongs to the selected path. Refresh the file list and try again.'
    )
  )

/** Distinguish genuine aliases from distinct canonical spellings before an irreversible delete. */
async function editorMatchesPosixDeletionPath(
  candidate: string,
  deletedPath: string,
  context: RuntimeFileOperationArgs
): Promise<boolean> {
  const parts = deletedPath.split('/').filter(Boolean)
  const candidateParts = candidate.split('/').filter(Boolean)
  let parent = ''
  for (const [index, name] of parts.entries()) {
    const candidateName = candidateParts[index]
    if (name !== candidateName) {
      if (candidateName === undefined || name.normalize('NFC') !== candidateName.normalize('NFC')) {
        throw ambiguousEditorPath()
      }
      const entries = await readRuntimeDirectory(context, parent || '/')
      const equivalent = entries.filter(
        (entry) => entry.name.normalize('NFC') === name.normalize('NFC')
      )
      // Two entries can even be hard links to one inode, but deleting either name doesn't delete the other.
      if (
        equivalent.some((entry) => entry.name === name) &&
        equivalent.some((entry) => entry.name === candidateName)
      ) {
        return false
      }
      const [targetExists, candidateExists] = await Promise.all([
        runtimePathExists(context, `${parent}/${name}`),
        runtimePathExists(context, `${parent}/${candidateName}`)
      ])
      if (!candidateExists && targetExists) {
        return false
      }
      // A single canonical listing entry and both names resolve: the filesystem treats these as aliases.
      if (equivalent.length !== 1 || !targetExists || !candidateExists) {
        throw ambiguousEditorPath()
      }
    }
    parent += `/${name}`
  }
  return true
}

export async function getFileExplorerDeletionEditorsForDelete(
  getState: () => AppState,
  deletedPath: string,
  context: RuntimeFileOperationArgs
): Promise<OpenFile[]> {
  const files = getFileExplorerDeletionEditors(getState(), deletedPath, context)
  if (!isPosixAbsolutePath(deletedPath)) {
    return files
  }
  const matches = createListedDeletionPathMatcher(deletedPath)
  const confirmed = new Set<string>()
  for (const file of files) {
    if (
      matches(file.filePath) ||
      (isPosixAbsolutePath(file.filePath) &&
        (await editorMatchesPosixDeletionPath(file.filePath, deletedPath, context)))
    ) {
      confirmed.add(file.id)
    }
  }
  // New or retargeted tabs can appear while directory reads wait. Do not delete around them.
  const current = getFileExplorerDeletionEditors(getState(), deletedPath, context)
  if (
    current.length !== files.length ||
    current.some(
      (file, index) => file.id !== files[index].id || file.filePath !== files[index].filePath
    )
  ) {
    throw ambiguousEditorPath()
  }
  return current.filter((file) => confirmed.has(file.id))
}

/** Saves edited tabs, then drains their autosaves so none can write the path back once it is deleted. */
export async function settleDeletionEditors(files: OpenFile[]): Promise<void> {
  // Quiescing alone would discard edits, and a failed save must stop the delete.
  await Promise.all(
    files.filter((file) => file.isDirty).map((file) => requestEditorFileSave({ fileId: file.id }))
  )
  await Promise.all(files.map((file) => requestEditorSaveQuiesce({ fileId: file.id })))
}
