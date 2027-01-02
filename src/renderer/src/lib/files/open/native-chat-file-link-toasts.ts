import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorMessage } from '@/runtime/errors/ipc-error'

export function showFileLinkNotFoundToast(filePath: string): void {
  toast.error(
    translate('components.native-chat.fileLinks.notFound', 'File not found: {{value0}}', {
      value0: filePath
    })
  )
}

/** The host could not be asked whether the file exists, so the toast must not claim it is gone. */
export function showFileLinkUnverifiableToast(filePath: string, error: unknown): void {
  toast.error(
    translate(
      'components.native-chat.fileLinks.unverifiable',
      "Couldn't check {{value0}}: {{value1}}",
      {
        value0: filePath,
        value1: readIpcErrorMessage(error) ?? String(error)
      }
    )
  )
}

export function showFileLinkMovedProjectToast(
  filePath: string,
  { displayName, distro }: { displayName: string; distro: string }
): void {
  toast.error(
    translate(
      'components.native-chat.fileLinks.movedProjectFile',
      "Can't open {{file}} here: {{project}} was moved to {{distro}}. Open the file from the project there.",
      { file: filePath, project: displayName, distro }
    )
  )
}

/** The path exists, but this computer has no route to it (e.g. a paired workspace folder no explorer owns). */
export function showFileLinkFolderUnavailableToast(
  filePath: string,
  options?: { action?: { label: string; onClick: () => void } }
): void {
  toast.error(
    translate(
      'components.native-chat.fileLinks.folderUnavailable',
      "This computer can't open the folder {{value0}}",
      { value0: filePath }
    ),
    options
  )
}

/** e.g. `~/x` when the workspace gives no way to know the home folder. */
export function showFileLinkUnresolvedToast(pathText: string): void {
  toast.error(
    translate(
      'components.native-chat.fileLinks.unresolved',
      "Couldn't resolve {{value0}} in this workspace",
      { value0: pathText }
    )
  )
}

/** An explicit "Open in Orca Browser" that showed no page; it never falls back to the editor silently. */
export function showFileOrcaBrowserOpenFailureToast(filePath: string): void {
  toast.error(
    translate(
      'components.native-chat.fileLinks.orcaBrowserFailed',
      "Couldn't open {{value0}} in the Orca Browser",
      { value0: filePath.split(/[\\/]/).pop() || filePath }
    )
  )
}
