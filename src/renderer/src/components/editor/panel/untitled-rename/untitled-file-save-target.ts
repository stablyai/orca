import { translate } from '@/i18n/i18n'
import { getRelativePathInsideRoot } from '@/lib/path'

/** Where the typed name and folder save the file, relative to the workspace; or why they can't, for the person. */
export function untitledFileSaveTarget({
  name,
  extension,
  dir,
  worktreePath
}: {
  name: string
  extension: string
  dir: string
  worktreePath: string
}): { relativePath: string; error?: undefined } | { error: string } {
  const typedName = name.trim()
  // A retyped extension in any case (`Notes.MD`) is the same extension, not part of the name.
  const stem =
    extension && typedName.slice(-extension.length).toLowerCase() === extension.toLowerCase()
      ? typedName.slice(0, -extension.length)
      : typedName
  if (!stem) {
    return {
      error: translate(
        'auto.components.editor.UntitledFileRenameDialog.nameEmpty',
        'Name cannot be empty'
      )
    }
  }
  if (/[/\\]/.test(stem)) {
    return {
      error: translate(
        'auto.components.editor.UntitledFileRenameDialog.nameHasSeparators',
        'Name cannot contain path separators'
      )
    }
  }

  const trimmedDir = dir.trim().replace(/[\\/]+$/, '')
  if (!trimmedDir) {
    return {
      error: translate(
        'auto.components.editor.UntitledFileRenameDialog.folderEmpty',
        'Folder path cannot be empty'
      )
    }
  }

  const relDir = getRelativePathInsideRoot(trimmedDir, worktreePath)
  if (relDir === null) {
    return {
      error: translate(
        'auto.components.editor.UntitledFileRenameDialog.folderOutsideWorkspace',
        'Folder must be inside the current workspace'
      )
    }
  }

  const fileName = `${stem}${extension}`
  return { relativePath: relDir ? `${relDir}/${fileName}` : fileName }
}
