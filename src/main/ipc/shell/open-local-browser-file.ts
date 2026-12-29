import { open, realpath } from 'node:fs/promises'
import { shell } from 'electron'
import {
  hasSafeExternalLocalBrowserFileExtension,
  normalizeExternalLocalBrowserFileUrl
} from '#shared/shell/opening/local-browser-file-url'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { openPathWithSystemDefault } from '../../system-default-open-path'
import {
  hasShebang,
  isArchiveContent,
  isNativeExecutable,
  type LinkedFileAction
} from './launchable-file-type'
import { inspectLinkedFile } from './linked-file-inspection'
import type { ShellCorePort } from './shell-core-port'
import { localFileUriPath, resolveOwnedPathTarget } from './shell-owned-path-target'

const CONTENT_INSPECTION_BYTES = 4096

export type OpenLocalBrowserFileDeps = {
  openExternal: (url: string) => Promise<void>
  openPath: (targetPath: string) => Promise<string>
  inspectFile: (targetPath: string) => Promise<LinkedFileAction>
}

const DEFAULT_DEPS: OpenLocalBrowserFileDeps = {
  openExternal: (url) => shell.openExternal(url),
  openPath: (targetPath) => openPathWithSystemDefault(targetPath),
  inspectFile: inspectLinkedFile
}

/** Reject disguised binaries, scripts, and archives even on platforms where `inspectLinkedFile` trusts non-+x document extensions. */
async function hasDisguisedLaunchableContent(filePath: string): Promise<boolean> {
  try {
    const handle = await open(filePath, 'r')
    try {
      const buffer = new Uint8Array(CONTENT_INSPECTION_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, CONTENT_INSPECTION_BYTES, 0)
      const head = buffer.subarray(0, bytesRead)
      return isNativeExecutable(head) || isArchiveContent(head) || hasShebang(head)
    } finally {
      await handle.close()
    }
  } catch {
    return true
  }
}

/**
 * Open a local web-document `file:` URL in the system default browser.
 * Enforces local host, allowlisted web-document extension (including symlink target),
 * regular file existence, and non-launchable content inspection before OS handoff.
 */
export async function openLocalBrowserFile(
  core: Pick<ShellCorePort, 'permitNetworkPaths'>,
  rawUrl: string,
  deps: OpenLocalBrowserFileDeps = DEFAULT_DEPS
): Promise<boolean> {
  const safeUrl = normalizeExternalLocalBrowserFileUrl(rawUrl)
  if (!safeUrl) {
    return false
  }
  const filePath = localFileUriPath(safeUrl)
  if (!filePath) {
    return false
  }
  const target = await resolveOwnedPathTarget(filePath, LOCAL_EXECUTION_HOST_ID, core)
  if (!target.ok || target.isDirectory) {
    return false
  }
  const resolvedPath = await realpath(target.path).catch(() => target.path)
  if (!hasSafeExternalLocalBrowserFileExtension(resolvedPath)) {
    return false
  }
  if ((await deps.inspectFile(target.path)) !== 'open') {
    return false
  }
  if (await hasDisguisedLaunchableContent(resolvedPath)) {
    return false
  }
  try {
    // Prefer openExternal(fileUrl) so ?query and #hash survive into the default browser.
    await deps.openExternal(safeUrl)
    return true
  } catch {
    // Fallback when an OS URI handler (e.g. Windows ShellExecute with ?query/#hash) rejects the file: URI.
    try {
      const errorMessage = await deps.openPath(target.path)
      return errorMessage.length === 0
    } catch {
      return false
    }
  }
}
