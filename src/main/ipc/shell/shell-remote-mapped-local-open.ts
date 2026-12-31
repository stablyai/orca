import { realpath, stat } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { shell } from 'electron'
import { normalizeRuntimePathForLocalPlatform } from '#shared/file-access/cross-platform-path'
import { resolveRemotePathMapping } from '#shared/file-access/remote-path-mapping'
import { escapeLiteralPercent } from '#shared/file-links/file-uri-path'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import { isRecord } from '#shared/validation/record'
import type { RuntimeFileOpenPosition } from '#shared/file-access/runtime-editor-file-open'
import type {
  ShellOpenRemoteMappedLocalRequest,
  ShellOpenRemoteMappedLocalResult
} from '#shared/shell/opening/shell-open-types'
import { isDeviceNamespacePath } from '../../filesystem/access/automatic-load-path-text'
import {
  openInDefaultCodeEditor,
  openPathInDefaultApp
} from '../../external-editors/default-app-location-open'
import { openHtmlFragmentInSystemBrowser } from '../../system/open-html-fragment-in-system-browser'
import { inspectLinkedFile } from './linked-file-inspection'
import { permitShellNetworkPaths, type ShellCorePort } from './shell-core-port'

type OpenRemoteMappedLocalDeps = {
  inspectFile: typeof inspectLinkedFile
  openInDefaultApp: (filePath: string, location?: RuntimeFileOpenPosition) => Promise<string>
  openInCodeEditor: (filePath: string, location?: RuntimeFileOpenPosition) => Promise<boolean>
  openHtmlFragment?: (url: URL) => Promise<boolean>
  showInFolder: (filePath: string) => void
  platform?: NodeJS.Platform
}

const DEFAULT_DEPS: OpenRemoteMappedLocalDeps = {
  inspectFile: (filePath) => inspectLinkedFile(filePath),
  openInDefaultApp: (filePath, location) => openPathInDefaultApp(filePath, location),
  openInCodeEditor: (filePath, location) => openInDefaultCodeEditor(filePath, location),
  openHtmlFragment: (url) => openHtmlFragmentInSystemBrowser(url),
  showInFolder: (filePath) => shell.showItemInFolder(filePath)
}

function getErrnoCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return undefined
  }
  return typeof error.code === 'string' ? error.code : undefined
}

function isNotFoundErrno(error: unknown): boolean {
  const code = getErrnoCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function isRealpathContainedInPrefix(
  realLocalPrefix: string,
  realTarget: string,
  platform: NodeJS.Platform
): boolean {
  const normPrefix = normalizeRuntimePathForLocalPlatform(realLocalPrefix, platform)
  const normTarget = normalizeRuntimePathForLocalPlatform(realTarget, platform)
  if (normTarget === normPrefix) {
    return true
  }
  if (normPrefix.endsWith('/')) {
    return normTarget.startsWith(normPrefix)
  }
  return normTarget.startsWith(`${normPrefix}/`)
}

function isValidRequestPayload(request: unknown): request is ShellOpenRemoteMappedLocalRequest {
  if (!isRecord(request)) {
    return false
  }
  return (
    typeof request.hostId === 'string' &&
    typeof request.remotePath === 'string' &&
    (request.mode === 'open' || request.mode === 'reveal') &&
    (request.requireDefaultEnabled === undefined ||
      typeof request.requireDefaultEnabled === 'boolean')
  )
}

function isSafeHtmlHash(
  htmlHash: unknown,
  targetPath: string,
  isDirectory: boolean
): htmlHash is string {
  if (typeof htmlHash !== 'string' || !htmlHash.startsWith('#') || isDirectory) {
    return false
  }
  if (!isHtmlFilePath(targetPath)) {
    return false
  }
  try {
    return !/\p{Cc}/u.test(decodeURIComponent(escapeLiteralPercent(htmlHash)))
  } catch {
    return false
  }
}

/**
 * Verifies a remote file path against client-local persisted path mappings, confirms async realpath
 * containment inside the mapped local folder, and opens or reveals the local copy safely.
 */
export async function openRemoteMappedLocalPath(
  core: Pick<ShellCorePort, 'getRemotePathMappings' | 'permitNetworkPaths'>,
  request: unknown,
  deps: OpenRemoteMappedLocalDeps = DEFAULT_DEPS
): Promise<ShellOpenRemoteMappedLocalResult> {
  if (!isValidRequestPayload(request)) {
    return { status: 'unmapped' }
  }

  const resolved = resolveRemotePathMapping({
    mappings: core.getRemotePathMappings(),
    hostId: request.hostId,
    remotePath: request.remotePath
  })
  if (!resolved) {
    return { status: 'unmapped' }
  }
  if (request.requireDefaultEnabled === true && resolved.mapping.openLocallyByDefault !== true) {
    return { status: 'unmapped' }
  }

  const { localPrefix, localPath } = resolved
  if (isDeviceNamespacePath(localPrefix) || isDeviceNamespacePath(localPath)) {
    return { status: 'unmapped' }
  }
  const permitted = await permitShellNetworkPaths([localPrefix, localPath], core)
  if (!permitted[0] || !permitted[1]) {
    return { status: 'not-found', localPath }
  }

  let realLocalPrefix: string
  try {
    realLocalPrefix = await realpath(localPrefix)
    const prefixStats = await stat(realLocalPrefix)
    if (!prefixStats.isDirectory()) {
      return { status: 'not-found', localPath }
    }
  } catch (error) {
    return { status: isNotFoundErrno(error) ? 'not-found' : 'failed', localPath }
  }

  let realTarget: string
  let targetIsDirectory: boolean
  try {
    realTarget = await realpath(localPath)
    if (
      !isRealpathContainedInPrefix(realLocalPrefix, realTarget, deps.platform ?? process.platform)
    ) {
      return { status: 'outside-mapping', localPath }
    }
    const targetStats = await stat(realTarget)
    targetIsDirectory = targetStats.isDirectory()
  } catch (error) {
    return { status: isNotFoundErrno(error) ? 'not-found' : 'failed', localPath }
  }

  if (request.mode === 'reveal') {
    try {
      deps.showInFolder(realTarget)
      return { status: 'revealed', localPath }
    } catch {
      return { status: 'failed', localPath }
    }
  }

  try {
    const action = await deps.inspectFile(realTarget)
    if (action === 'view-as-text') {
      if (await deps.openInCodeEditor(realTarget, request.location)) {
        return { status: 'opened', localPath }
      }
      deps.showInFolder(realTarget)
      return { status: 'revealed', localPath }
    }
    if (action !== 'open') {
      deps.showInFolder(realTarget)
      return { status: 'revealed', localPath }
    }
    if (request.htmlHash !== undefined) {
      if (!isSafeHtmlHash(request.htmlHash, realTarget, targetIsDirectory)) {
        return { status: 'failed', localPath }
      }
      const url = pathToFileURL(realTarget)
      url.hash = request.htmlHash
      const openHtml = deps.openHtmlFragment ?? openHtmlFragmentInSystemBrowser
      return (await openHtml(url))
        ? { status: 'opened', localPath }
        : { status: 'failed', localPath }
    }
    const errorMessage = await deps.openInDefaultApp(realTarget, request.location)
    return errorMessage.length === 0
      ? { status: 'opened', localPath }
      : { status: 'failed', localPath }
  } catch {
    return { status: 'failed', localPath }
  }
}
