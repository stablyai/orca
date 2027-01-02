import { pathToFileURL } from 'node:url'
import { escapeLiteralPercent } from '#shared/file-links/file-uri-path'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import type { RuntimeFileOpenPosition } from '#shared/file-access/runtime-editor-file-open'
import type { ShellOpenFileResult } from '#shared/shell/opening/shell-open-types'
import {
  openInDefaultCodeEditor,
  openPathInDefaultApp
} from '../../external-editors/default-app-location-open'
import { SYSTEM_OPEN_UNCONFIRMED } from '../../system-default-open-path'
import { openHtmlFragmentInSystemBrowser } from '../../system/open-html-fragment-in-system-browser'
import { inspectLinkedFile } from './linked-file-inspection'
import type { ShellCorePort } from './shell-core-port'
import { openInFileManager } from './shell-file-manager-open'
import { resolveOwnedPathTarget } from './shell-owned-path-target'

/**
 * Open a linked file with the OS default app unless that would run it. Launchable binaries and
 * bundles are revealed; launchable text (scripts) opens only in a known editor and is
 * otherwise revealed, or with `textInEditor` left to the caller to show in Orca. Main decides; the
 * renderer only learns the outcome.
 */
export async function openWithSystemDefault(
  core: ShellCorePort,
  pathValue: string,
  ownerHostId: unknown,
  textInEditor: boolean,
  location?: RuntimeFileOpenPosition,
  options?: { directoryOnly?: boolean; htmlHash?: unknown }
): Promise<ShellOpenFileResult> {
  // Why owned resolution: a WSL host's file opens in place, through its share or its Windows drive.
  const target = await resolveOwnedPathTarget(pathValue, ownerHostId, core)
  if (!target.ok) {
    return 'failed'
  }
  try {
    const directoryOnly = options?.directoryOnly === true
    const action = await inspectLinkedFile(
      target.path,
      directoryOnly ? { directoryOnly: true } : undefined
    )
    if (action === 'not-directory') {
      return 'failed'
    }
    if (action === 'view-as-text') {
      if (textInEditor) {
        return 'open-in-editor'
      }
      if (await openInDefaultCodeEditor(target.path, location)) {
        return 'opened'
      }
    }
    if (action !== 'open') {
      return (await openInFileManager(core, pathValue, ownerHostId)).ok ? 'revealed' : 'failed'
    }
    const htmlHash = options?.htmlHash
    if (htmlHash !== undefined) {
      if (
        typeof htmlHash !== 'string' ||
        !htmlHash.startsWith('#') ||
        target.isDirectory ||
        !isHtmlFilePath(target.path) ||
        /\p{Cc}/u.test(decodeURIComponent(escapeLiteralPercent(htmlHash)))
      ) {
        return 'failed'
      }
      // The inspected path stays a filesystem path until the OS browser handoff.
      const url = pathToFileURL(target.path)
      url.hash = htmlHash
      return (await openHtmlFragmentInSystemBrowser(url)) ? 'opened' : 'failed'
    }
    const errorMessage = await openPathInDefaultApp(target.path, location)
    if (errorMessage === SYSTEM_OPEN_UNCONFIRMED) {
      return 'unconfirmed'
    }
    return errorMessage.length === 0 ? 'opened' : 'failed'
  } catch {
    return 'failed'
  }
}
