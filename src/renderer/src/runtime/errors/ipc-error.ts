import { wslSetVersion2Command } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { BACKEND_OUTCOME_UNKNOWN_MESSAGE } from '#shared/backend/backend-document-ipc'
import { translate } from '../../i18n/i18n'
import type { Translate } from '../../i18n/use-translate'
import {
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from '#shared/agent-launch/choices/opencode-model-refusals'
import {
  ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR,
  ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR
} from '#shared/worktree/removal/archive-hook-removal-gate'
import { PARTIAL_WORKTREE_REMOVAL_WARNING } from '#shared/worktree/removal/removal'
import { wslBridgeOfflineRefusalText } from './wsl-bridge-offline-refusal-text'
import { wslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

// Unanchored so caller-owned context around an Electron wrapper survives; strips bare class names from empty Error().
const IPC_INVOKE_PREFIX =
  /Error invoking remote method '[^']*':\s*(?:((?:[A-Za-z_$][\w$]*)?Error)(?::\s*|\s*$))?/
const IPC_INVOKE_REJECTION = /^Error invoking remote method '[^']*': /
const IPC_HANDLER_PREFIX =
  /Error occurred in handler for '[^']*':\s*(?:((?:[A-Za-z_$][\w$]*)?Error)(?::\s*|\s*$))?/
// Remove unwrapped main-process class names so they cannot push actionable text off the toast’s first line (#19334).
const ERROR_CLASS_PREFIX = /^(?:[A-Za-z_$][\w$]*)?Error:\s*/
const FOLDER_MISSING_REFUSAL = /^Folder does not exist: (.+)\. Choose an existing folder\.$/s
const PATH_NOT_FOLDER_REFUSAL = /^Path is not a folder: (.+)\. Choose a folder instead\.$/s
const FOLDER_INACCESSIBLE_REFUSAL =
  /^Cannot access folder: (.+)\. Check its permissions and try again\.$/s
const ENTRY_EXISTS_REFUSAL = /^A file or folder named '(.+)' already exists in this location$/s
const CREATE_DENIED_REFUSAL = /^Permission denied: unable to create '(.+)'$/s
const WINDOWS_NAME_REFUSAL = /^'(.+)' can't be used as a file or folder name on Windows$/s

/** True when the message starts with the wrapper ipcRenderer.invoke adds when a main handler throws. */
export function isIpcInvokeRejection(message: string): boolean {
  return IPC_INVOKE_REJECTION.test(message)
}

export function localizeWorktreeRemovalWarning(error: string, t: Translate = translate): string {
  if (!error.startsWith(PARTIAL_WORKTREE_REMOVAL_WARNING)) {
    return error
  }
  const warning = t(
    'auto.components.sidebar.delete.worktree.toast.partialRemoval',
    'Orca moved this checkout aside and may already have deleted some files.'
  )
  return warning + error.slice(PARTIAL_WORKTREE_REMOVAL_WARNING.length)
}

export const outcomeUnknownText = (t: Translate = translate): string =>
  t(
    'components.toastFallbacks.orcaRestartedMayBeDone',
    'Orca restarted before it could confirm this. It may have been done.'
  )

/** Toast words: a title saying it failed would contradict a lost answer, so that sentence is the title. */
export function failureToastText(
  mayBeDone: boolean,
  title: string,
  description: string | undefined,
  subject?: string
): [title: string, words: { description?: string }] {
  return mayBeDone ? [outcomeUnknownText(), { description: subject }] : [title, { description }]
}

/** For calls that run no Git hook, where only Orca itself can have written the whole sentence. */
export const uncodedFailureToastText = (
  title: string,
  description: string | undefined,
  subject?: string
): [title: string, words: { description?: string }] =>
  failureToastText(
    description !== undefined && unwrapIpcErrorMessage(description) === outcomeUnknownText(),
    title,
    description,
    subject
  )

export function unwrapIpcErrorMessage(
  message: string,
  t: Translate = translate
): string | undefined {
  const wrapped = IPC_INVOKE_PREFIX.test(message) || IPC_HANDLER_PREFIX.test(message)
  const detail = message.replace(IPC_INVOKE_PREFIX, '').replace(IPC_HANDLER_PREFIX, '').trim()
  // Strip class names only from unwrapped main errors; preserve local TypeError identity.
  const unwrapped = wrapped ? detail.replace(ERROR_CLASS_PREFIX, '').trim() : detail
  if (unwrapped === BACKEND_OUTCOME_UNKNOWN_MESSAGE) {
    return outcomeUnknownText(t)
  }
  switch (unwrapped) {
    case OPENCODE_MODEL_VERSION_REFUSAL:
      return t('agentLaunch.opencode.updateRequired', OPENCODE_MODEL_VERSION_REFUSAL)
    case OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL:
      return t('agentLaunch.opencode.versionUnreadable', OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL)
    case OPENCODE_MODEL_NOT_FOUND_REFUSAL:
      return t('agentLaunch.opencode.notFound', OPENCODE_MODEL_NOT_FOUND_REFUSAL)
    case OPENCODE_MODEL_CONFIG_REFUSAL:
      return t('agentLaunch.opencode.invalidConfig', OPENCODE_MODEL_CONFIG_REFUSAL)
    case OPENCODE_MODEL_TRANSPORT_REFUSAL:
      return t('agentLaunch.opencode.unsupportedLaunch', OPENCODE_MODEL_TRANSPORT_REFUSAL)
    // Folder-link and project-path refusals are English contract text from renderer and main.
    case 'Project path must be an absolute path':
      return t('projectSetup.absolutePath', 'Project path must be an absolute path')
    case 'This folder is already linked to another project.':
      return t(
        'projectSetup.folderAlreadyLinked',
        'This folder is already linked to another project.'
      )
    case 'A folder project must link to a folder on the selected host.':
      return t(
        'projectSetup.folderRequired',
        'A folder project must link to a folder on the selected host.'
      )
    case 'Cannot identify a unique source folder. Select the project again.':
      return t(
        'projectSetup.ambiguousSourceFolder',
        'Cannot identify a unique source folder. Select the project again.'
      )
    case 'Could not confirm the folder link on the destination host.':
      return t(
        'projectSetup.destinationLinkUnconfirmed',
        'Could not confirm the folder link on the destination host.'
      )
    case 'Could not confirm the project identity on the source host.':
      return t(
        'projectSetup.sourceIdentityUnconfirmed',
        'Could not confirm the project identity on the source host.'
      )
    case 'The destination was added, but the source link could not be confirmed. Reconnect the source and retry this setup.':
      return t(
        'projectSetup.sourceLinkUnconfirmed',
        'The destination was added, but the source link could not be confirmed. Reconnect the source and retry this setup.'
      )
    case 'Update Orca on this host to link folder projects.':
      return t(
        'projectSetup.folderLinkUpdateRequired',
        'Update Orca on this host to link folder projects.'
      )
    case "Enter a folder name that isn't . or .. and has no / or \\":
      return t(
        'entryCreation.invalidFolderName',
        "Enter a folder name that isn't . or .. and has no / or \\"
      )
    case 'Open a drive before creating a folder':
      return t('entryCreation.driveRequired', 'Open a drive before creating a folder')
    case 'This name or its full path is too long. Enter a shorter name.':
      return t(
        'entryCreation.nameTooLong',
        'This name or its full path is too long. Enter a shorter name.'
      )
    default: {
      const existing = ENTRY_EXISTS_REFUSAL.exec(unwrapped)
      if (existing) {
        return t(
          'entryCreation.alreadyExists',
          "A file or folder named '{{name}}' already exists in this location",
          { name: existing[1] }
        )
      }
      const denied = CREATE_DENIED_REFUSAL.exec(unwrapped)
      if (denied) {
        return t(
          'entryCreation.permissionDenied',
          "Permission denied: unable to create '{{name}}'",
          { name: denied[1] }
        )
      }
      const windowsName = WINDOWS_NAME_REFUSAL.exec(unwrapped)
      if (windowsName) {
        return t(
          'entryCreation.windowsName',
          "'{{name}}' can't be used as a file or folder name on Windows",
          { name: windowsName[1] }
        )
      }
      const missingFolder = FOLDER_MISSING_REFUSAL.exec(unwrapped)
      if (missingFolder) {
        return t(
          'projectSetup.folderDoesNotExist',
          'Folder does not exist: {{path}}. Choose an existing folder.',
          { path: missingFolder[1] }
        )
      }
      const notFolder = PATH_NOT_FOLDER_REFUSAL.exec(unwrapped)
      if (notFolder) {
        return t(
          'projectSetup.pathNotFolder',
          'Path is not a folder: {{path}}. Choose a folder instead.',
          { path: notFolder[1] }
        )
      }
      const inaccessible = FOLDER_INACCESSIBLE_REFUSAL.exec(unwrapped)
      if (inaccessible) {
        return t(
          'projectSetup.folderInaccessible',
          'Cannot access folder: {{path}}. Check its permissions and try again.',
          { path: inaccessible[1] }
        )
      }
      if (unwrapped.startsWith(ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR)) {
        const changed = t(
          'worktree.archiveTrust.changedKept',
          "Archive script didn't run: orca.yaml changed after you approved it. The workspace was kept. Delete it again to review the new script."
        )
        // The host can append branches that nested deletions kept.
        return changed + unwrapped.slice(ARCHIVE_HOOK_CHANGED_REMOVAL_ERROR.length)
      }
      if (unwrapped.startsWith(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR)) {
        const unreadable = t(
          'worktree.archiveTrust.unreadableKept',
          "Archive script didn't run: orca.yaml can't be read. The workspace was kept. Fix the file, or delete again to delete without the script."
        )
        return unreadable + unwrapped.slice(ARCHIVE_HOOK_UNREADABLE_REMOVAL_ERROR.length)
      }
      // Main's offline-bridge refusal is English text (the IPC contract); show the locale's copy.
      const offline = wslBridgeOfflineRefusal(unwrapped)
      if (offline) {
        const { distro, drive, driveProject } = offline
        return wslBridgeOfflineRefusalText(
          driveProject ? 'driveProject' : drive ? 'drive' : 'project',
          { distro, command: wslSetVersion2Command(distro) },
          t
        )
      }
      return unwrapped || undefined
    }
  }
}

export function compactIpcErrorMessage(message: string, t?: Translate): string | undefined {
  return unwrapIpcErrorMessage(message, t)?.split('\n')[0]?.trim() || undefined
}
export function readIpcErrorDetail(error: unknown): string | undefined {
  return error instanceof Error ? unwrapIpcErrorMessage(error.message) : undefined
}

export function readIpcErrorDetailOrName(error: unknown): string {
  if (!(error instanceof Error) && typeof error !== 'string') {
    return String(error)
  }
  const message = typeof error === 'string' ? error : error.message
  return (
    unwrapIpcErrorMessage(message) ??
    IPC_HANDLER_PREFIX.exec(message)?.[1] ??
    IPC_INVOKE_PREFIX.exec(message)?.[1] ??
    (typeof error === 'string' ? error : error.name)
  )
}

export function readIpcErrorMessage(error: unknown): string | undefined {
  return error instanceof Error ? compactIpcErrorMessage(error.message) : undefined
}

// Preserve the legacy contract: wrapped errors are compact, while plain errors retain detail.
export function extractIpcErrorMessage(err: unknown, fallback: string): string {
  return (err instanceof Error ? displayIpcErrorMessage(err.message) : undefined) ?? fallback
}

export function displayIpcErrorMessage(message: string, t?: Translate): string | undefined {
  const detail = unwrapIpcErrorMessage(message, t)
  if (!detail) {
    return undefined
  }
  const wrapped = IPC_INVOKE_PREFIX.test(message) || IPC_HANDLER_PREFIX.test(message)
  return wrapped ? detail.split('\n')[0]?.trim() || undefined : detail
}
