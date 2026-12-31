// Reset the folder-class TCC grant, prompt from Orca, then probe whether a fresh daemon can read it.

import { app } from 'electron'
import { dirname, resolve } from 'node:path'
import type { MacTccFolderClass } from '#shared/telemetry/daemon-adoption-telemetry'
import {
  resetDaemonFolderAccess,
  type MacFolderAccessPromptResult,
  type DaemonFolderAccessResetResult
} from './daemon-folder-access-reset-flow'
import { readMacosBundleId, resetMacosTccPermission } from '../../macos-permissions/macos-tcc-reset'
import { enumerateDirectoryOnce } from './directory-enumeration-probe'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'

export type { DaemonFolderAccessResetResult } from './daemon-folder-access-reset-flow'

const TCC_SERVICE_BY_CWD_CLASS: Record<MacTccFolderClass, string> = {
  documents: 'SystemPolicyDocumentsFolder',
  desktop: 'SystemPolicyDesktopFolder',
  downloads: 'SystemPolicyDownloadsFolder'
}

/** Orca.app/Contents/MacOS/Orca → Orca.app, whose bundle ID identifies its TCC grants. */
function runningAppBundlePath(): string {
  return resolve(dirname(app.getPath('exe')), '..', '..')
}

/** An unanswered macOS sheet must not keep the fix dialog busy for the rest of the session. */
const PROMPT_DEADLINE_MS = 60_000

/** Read from the app to attribute the TCC prompt to Orca; async I/O keeps main responsive.
 * A deadline stops waiting but cannot cancel an unanswered prompt's read. */
async function promptByReadingFolder(path: string): Promise<boolean> {
  let deadline: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      // This read triggers the prompt; the fresh-daemon probe judges access.
      enumerateDirectoryOnce(path).then(() => true),
      new Promise<false>((resolve) => {
        deadline = setTimeout(() => resolve(false), PROMPT_DEADLINE_MS)
      })
    ])
  } finally {
    clearTimeout(deadline)
  }
}

/** Runs the Orca-attributed TCC reset and folder prompt on Electron main. */
export async function resetAndPromptMacFolderAccess(
  cwdClass: MacTccFolderClass,
  canonicalPath: string,
  signal?: AbortSignal
): Promise<MacFolderAccessPromptResult> {
  if (process.platform !== 'darwin' || signal?.aborted) {
    return { status: 'unsupported' }
  }
  const bundleId = await readMacosBundleId(runningAppBundlePath())
  if (bundleId === null || signal?.aborted) {
    return { status: 'unsupported' }
  }
  if (!(await resetMacosTccPermission(TCC_SERVICE_BY_CWD_CLASS[cwdClass], bundleId)).ok) {
    return { status: 'reset_failed' }
  }
  if (signal?.aborted) {
    return { status: 'prompted', prompted: false }
  }
  return { status: 'prompted', prompted: await promptByReadingFolder(canonicalPath) }
}

export async function resetFolderAccessForDaemon(
  identity: DaemonEndpointIdentity | null
): Promise<DaemonFolderAccessResetResult> {
  return resetDaemonFolderAccess(identity, resetAndPromptMacFolderAccess)
}
