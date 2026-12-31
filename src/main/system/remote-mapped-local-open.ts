import { pathToFileURL } from 'node:url'
import { shell } from 'electron'
import {
  resolveRemotePathMapping,
  type RemotePathMapping
} from '#shared/file-access/remote-path-mapping'
import { extractUncShareHost } from '#shared/file-access/unc-host'
import { escapeLiteralPercent } from '#shared/file-links/file-uri-path'
import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import type { RuntimeFileOpenPosition } from '#shared/file-access/runtime-editor-file-open'
import type {
  ShellOpenRemoteMappedLocalRequest,
  ShellOpenRemoteMappedLocalResult
} from '#shared/shell/opening/shell-open-types'
import { isRecord } from '#shared/validation/record'
import {
  openInDefaultCodeEditor,
  openPathInDefaultApp
} from '../external-editors/default-app-location-open'
import { isUnconfirmedSystemDefaultOpen } from '../system-default-open-path'
import { openHtmlFragmentInSystemBrowserWithOutcome } from './open-html-fragment-in-system-browser'
import {
  DEFAULT_REMOTE_MAPPED_FS_OPS,
  isNotFoundErrno,
  isRealpathContainedInPrefix,
  isWindowsDevicePathForPlatform,
  verifySymlinkChainNetworkPolicy,
  type RemoteMappedFsOps
} from './remote-mapped-symlink-guard'

type RemoteMappedLinkedFileAction = 'open' | 'view-as-text' | 'reveal'

export type RemoteMappedLocalOpenPort = {
  getRemotePathMappings(): readonly RemotePathMapping[] | undefined
  permitNetworkPaths(paths: readonly string[]): Promise<readonly boolean[]>
  inspectFile(filePath: string): Promise<RemoteMappedLinkedFileAction>
}

type OpenRemoteMappedLocalDeps = {
  openInDefaultApp: (filePath: string, location?: RuntimeFileOpenPosition) => Promise<string>
  openInCodeEditor: (filePath: string, location?: RuntimeFileOpenPosition) => Promise<boolean>
  openHtmlFragment?: (url: URL) => Promise<'opened' | 'unconfirmed' | 'failed'>
  showInFolder: (filePath: string) => void
  platform?: NodeJS.Platform
  fsOps?: RemoteMappedFsOps
}

const DEFAULT_DEPS: OpenRemoteMappedLocalDeps = {
  openInDefaultApp: (filePath, location) => openPathInDefaultApp(filePath, location),
  openInCodeEditor: (filePath, location) => openInDefaultCodeEditor(filePath, location),
  openHtmlFragment: (url) => openHtmlFragmentInSystemBrowserWithOutcome(url),
  showInFolder: (filePath) => shell.showItemInFolder(filePath)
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

async function resolveVerifiedMappedTarget({
  localPrefix,
  localPath,
  relativeSegments,
  permitNetworkPaths,
  fsOps,
  platform
}: {
  localPrefix: string
  localPath: string
  relativeSegments: readonly string[]
  permitNetworkPaths: (paths: readonly string[]) => Promise<readonly boolean[]>
  fsOps: RemoteMappedFsOps
  platform: NodeJS.Platform
}): Promise<
  | { ok: true; realTarget: string; targetIsDirectory: boolean }
  | { ok: false; result: ShellOpenRemoteMappedLocalResult }
> {
  const prefixWalk = await verifySymlinkChainNetworkPolicy({
    basePath: localPrefix,
    permitNetworkPaths,
    fsOps,
    platform
  })
  if (!prefixWalk.ok) {
    return { ok: false, result: { status: prefixWalk.reason, localPath } }
  }

  let realLocalPrefix: string
  try {
    realLocalPrefix = await fsOps.realpath(prefixWalk.resolvedPath)
    const prefixStats = await fsOps.stat(realLocalPrefix)
    if (!prefixStats.isDirectory()) {
      return { ok: false, result: { status: 'not-found', localPath } }
    }
  } catch (error) {
    return {
      ok: false,
      result: { status: isNotFoundErrno(error) ? 'not-found' : 'failed', localPath }
    }
  }

  const targetWalk = await verifySymlinkChainNetworkPolicy({
    basePath: realLocalPrefix,
    relativeSegments,
    permitNetworkPaths,
    fsOps,
    platform
  })
  if (!targetWalk.ok) {
    return { ok: false, result: { status: targetWalk.reason, localPath } }
  }

  try {
    const realTarget = await fsOps.realpath(targetWalk.resolvedPath)
    if (!(await isRealpathContainedInPrefix(realLocalPrefix, realTarget, platform, fsOps))) {
      return { ok: false, result: { status: 'outside-mapping', localPath } }
    }
    const targetStats = await fsOps.stat(realTarget)
    return { ok: true, realTarget, targetIsDirectory: targetStats.isDirectory() }
  } catch (error) {
    return {
      ok: false,
      result: { status: isNotFoundErrno(error) ? 'not-found' : 'failed', localPath }
    }
  }
}

/**
 * Verifies a remote file path against client-local persisted path mappings, confirms async symlink
 * network policy and realpath containment inside the mapped local folder, and opens or reveals it.
 */
export async function openRemoteMappedLocalPath(
  port: RemoteMappedLocalOpenPort,
  request: unknown,
  deps: OpenRemoteMappedLocalDeps = DEFAULT_DEPS
): Promise<ShellOpenRemoteMappedLocalResult> {
  if (!isValidRequestPayload(request)) {
    return { status: 'unmapped' }
  }

  const resolved = resolveRemotePathMapping({
    mappings: port.getRemotePathMappings(),
    hostId: request.hostId,
    remotePath: request.remotePath
  })
  if (!resolved) {
    return { status: 'unmapped' }
  }
  if (request.requireDefaultEnabled === true && resolved.mapping.openLocallyByDefault !== true) {
    return { status: 'unmapped' }
  }

  const { localPrefix, localPath, relativeSegments } = resolved
  const platform = deps.platform ?? process.platform
  if (
    isWindowsDevicePathForPlatform(localPrefix, platform) ||
    isWindowsDevicePathForPlatform(localPath, platform)
  ) {
    return { status: 'unmapped' }
  }
  const permitted = await port.permitNetworkPaths([localPrefix, localPath])
  if (!permitted[0] || !permitted[1]) {
    const uncHost =
      platform === 'win32'
        ? (extractUncShareHost(localPrefix) ?? extractUncShareHost(localPath))
        : null
    if (uncHost) {
      return { status: 'unc-host-not-allowed', localPath, uncHost }
    }
    return { status: 'not-found', localPath }
  }

  const fsOps = deps.fsOps ?? DEFAULT_REMOTE_MAPPED_FS_OPS
  const verified = await resolveVerifiedMappedTarget({
    localPrefix,
    localPath,
    relativeSegments,
    permitNetworkPaths: (paths) => port.permitNetworkPaths(paths),
    fsOps,
    platform
  })
  if (!verified.ok) {
    return verified.result
  }

  const { realTarget, targetIsDirectory } = verified
  if (request.mode === 'reveal') {
    try {
      deps.showInFolder(realTarget)
      return { status: 'revealed', localPath }
    } catch {
      return { status: 'failed', localPath }
    }
  }

  try {
    const action = await port.inspectFile(realTarget)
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
      const openHtml = deps.openHtmlFragment ?? openHtmlFragmentInSystemBrowserWithOutcome
      return { status: await openHtml(url), localPath }
    }
    const errorMessage = await deps.openInDefaultApp(realTarget, request.location)
    if (errorMessage.length === 0) {
      return { status: 'opened', localPath }
    }
    if (isUnconfirmedSystemDefaultOpen(errorMessage)) {
      return { status: 'unconfirmed', localPath }
    }
    return { status: 'failed', localPath }
  } catch {
    return { status: 'failed', localPath }
  }
}
