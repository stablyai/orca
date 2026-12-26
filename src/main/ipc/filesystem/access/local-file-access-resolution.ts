import { dirname, isAbsolute, resolve } from 'node:path'
import { expandIfHomeRelativePath } from './home-relative-local-path'
import { stat } from 'node:fs/promises'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import {
  formatUncHostNotAllowedMessage,
  type LocalFileAccess
} from '../../../../shared/file-access/local-file-access'
import { extractUncShareHost } from '../../../../shared/file-access/unc-host'
import { isApprovedUncHost } from './unc-host-approval'
import {
  PATH_ACCESS_DENIED_MESSAGE,
  resolveAuthorizedPath,
  type ResolveAuthorizedPathOptions
} from './filesystem-auth'
import { isDescendantOrEqualAsync } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { getFloatingWorkspaceFileRoots } from '../../../workspaces/paths/floating-workspace-directory'
import { isDeviceNamespacePath, isNetworkSharePath } from './automatic-load-path-text'
import { isWindowsReservedDeviceName } from '../../../filesystem/windows-entry-name'
import { NOT_A_REGULAR_FILE_MESSAGE } from '../../../filesystem/local-file-io/local-regular-file-read'
import { isChatImageTarget } from './chat-image-target'
import {
  realpathAcrossWslDriveMount,
  windowsFsPath
} from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { resolveProjectFolderLinkPath } from '../../shell/project-folder-link-path'

const USER_FILE_NEEDS_ABSOLUTE_PATH_MESSAGE =
  'Access denied: a file opened by name needs an absolute path.'
const USER_FILE_ACCESS: LocalFileAccess = { kind: 'user-file' }

const CHAT_IMAGE_TYPE_MESSAGE = 'Access denied: a chat can only show local image files.'

export async function resolveDesktopAuthorizedPath(
  targetPath: string,
  store: RuntimeStore,
  options: ResolveAuthorizedPathOptions = {}
): Promise<string> {
  return resolveAuthorizedPath(targetPath, store, {
    ...options,
    ...(await getFloatingWorkspaceFileRoots(store))
  })
}

/** User-named absolute or home-relative paths require no root and grant no persistent access. */
function resolveUserNamedLocalPath(targetPath: string, store: RuntimeStore): string {
  const normalizedTarget =
    typeof targetPath === 'string' ? expandIfHomeRelativePath(targetPath) : ''
  // Reject raw relative and drive-relative paths before resolve can anchor them to main's cwd.
  if (!isAbsolute(normalizedTarget)) {
    throw new Error(USER_FILE_NEEDS_ABSOLUTE_PATH_MESSAGE)
  }
  const resolvedTarget = resolve(normalizedTarget)
  // Device namespace and Windows reserved device names never allow unprompted or user-named I/O.
  if (isRefusedAutomaticLoadPath(normalizedTarget) || isRefusedAutomaticLoadPath(resolvedTarget)) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  // External SMB shares require an explicit approved host (registered SMB roots already passed above).
  if (isNetworkSharePath(resolvedTarget)) {
    const host = extractUncShareHost(resolvedTarget)
    if (!host) {
      throw new Error(PATH_ACCESS_DENIED_MESSAGE)
    }
    if (!isApprovedUncHost(host, store.getSettings().allowedUncHosts)) {
      throw new Error(formatUncHostNotAllowedMessage(host))
    }
  }
  return resolvedTarget
}

/** Require an existing regular user-named file; project paths retain normal canonicalization. */
export async function resolveUserNamedRegularFile(
  targetPath: string,
  store: RuntimeStore
): Promise<string> {
  const filePath = await resolveLocalRequestPath(targetPath, USER_FILE_ACCESS, store, 'read')
  if (!(await stat(windowsFsPath(filePath))).isFile()) {
    throw new Error(NOT_A_REGULAR_FILE_MESSAGE)
  }
  return filePath
}

// Resolve path text first because devices can hide behind dot and parent segments.
function isRefusedAutomaticLoadPath(filePath: string): boolean {
  return isDeviceNamespacePath(filePath) || isWindowsReservedDeviceName(filePath)
}

/** Allow document-local resources; reject outside-folder or network paths before filesystem access and contain symlink targets. */
async function resolveDocumentResourcePath(
  targetPath: string,
  documentPath: string
): Promise<string> {
  if (
    typeof targetPath !== 'string' ||
    !isAbsolute(targetPath) ||
    typeof documentPath !== 'string' ||
    !isAbsolute(documentPath)
  ) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  const resolvedTarget = resolve(targetPath)
  if (isRefusedAutomaticLoadPath(resolvedTarget)) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  const documentFolder = dirname(resolve(documentPath))
  if (
    isNetworkSharePath(resolvedTarget) ||
    !(await isDescendantOrEqualAsync(resolvedTarget, documentFolder))
  ) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  const realTarget = resolve(await realpathAcrossWslDriveMount(resolvedTarget))
  const realFolder = resolve(await realpathAcrossWslDriveMount(documentFolder))
  if (
    !(await isDescendantOrEqualAsync(realTarget, realFolder)) ||
    isRefusedAutomaticLoadPath(realTarget)
  ) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  return realTarget
}

/** Chat accepts absolute images by real target type; network shares are readable only inside registered project roots. */
async function resolveChatImagePath(targetPath: string, store: RuntimeStore): Promise<string> {
  if (typeof targetPath !== 'string' || !isAbsolute(targetPath)) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  const resolvedTarget = resolve(targetPath)
  if (isRefusedAutomaticLoadPath(resolvedTarget)) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  if (isNetworkSharePath(resolvedTarget)) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  const realTarget = resolve(await realpathAcrossWslDriveMount(resolvedTarget))
  if (isRefusedAutomaticLoadPath(realTarget)) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  if (isNetworkSharePath(realTarget) && !isNetworkSharePath(resolvedTarget)) {
    // A local link can resolve onto a share; only registered project roots authorize that target.
    await resolveDesktopAuthorizedPath(realTarget, store)
  }
  // A .png symlink to a secret is not an image.
  if (!(await isChatImageTarget(realTarget))) {
    throw new Error(CHAT_IMAGE_TYPE_MESSAGE)
  }
  return realTarget
}

/** Writes beside an opened document must remain within its real folder. */
async function resolveDocumentFolderPath(
  targetPath: string,
  documentPath: string
): Promise<string> {
  if (
    typeof targetPath !== 'string' ||
    !isAbsolute(targetPath) ||
    typeof documentPath !== 'string' ||
    !isAbsolute(documentPath)
  ) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  const resolvedTarget = resolve(targetPath)
  const documentFolder = dirname(resolve(documentPath))
  if (
    isRefusedAutomaticLoadPath(resolvedTarget) ||
    !(await isDescendantOrEqualAsync(resolvedTarget, documentFolder))
  ) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  const realTarget = resolve(await realpathAcrossWslDriveMount(resolvedTarget))
  const realFolder = resolve(await realpathAcrossWslDriveMount(documentFolder))
  if (
    isRefusedAutomaticLoadPath(realTarget) ||
    !(await isDescendantOrEqualAsync(realTarget, realFolder))
  ) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  return realTarget
}

function isOpenedDocument(targetPath: unknown, documentPath: string): boolean {
  return (
    typeof targetPath === 'string' &&
    isAbsolute(targetPath) &&
    isAbsolute(documentPath) &&
    resolve(targetPath) === resolve(documentPath)
  )
}

// Unknown IPC access kinds fall back to ordinary project-root authorization.
function parseLocalFileAccess(access: unknown): LocalFileAccess | undefined {
  if (typeof access !== 'object' || access === null || !('kind' in access)) {
    return undefined
  }
  if (access.kind === 'user-file') {
    return { kind: 'user-file' }
  }
  if (access.kind === 'chat-image') {
    return { kind: 'chat-image' }
  }
  if (
    access.kind === 'document-folder' &&
    'documentPath' in access &&
    typeof access.documentPath === 'string'
  ) {
    return { kind: 'document-folder', documentPath: access.documentPath }
  }
  if (access.kind === 'project-folder-link') {
    return { kind: 'project-folder-link' }
  }
  if (
    access.kind === 'document-resource' &&
    'documentPath' in access &&
    typeof access.documentPath === 'string'
  ) {
    return { kind: 'document-resource', documentPath: access.documentPath }
  }
  return undefined
}

export type LocalRequestOperation =
  | 'read'
  | 'list'
  | 'write'
  | 'rename-from'
  | 'rename-to'
  | 'import-into'

type KindRule = (targetPath: string) => Promise<string>

function declaredKindRule(
  fileAccess: LocalFileAccess,
  operation: LocalRequestOperation,
  store: RuntimeStore
): KindRule | undefined {
  switch (fileAccess.kind) {
    case 'user-file':
      // Only the opened document itself receives rename access; listings need a project folder link.
      return operation !== 'import-into' && operation !== 'list'
        ? async (targetPath) => resolveUserNamedLocalPath(targetPath, store)
        : undefined
    case 'document-resource':
      return operation === 'read'
        ? (targetPath) => resolveDocumentResourcePath(targetPath, fileAccess.documentPath)
        : undefined
    case 'chat-image':
      return operation === 'read'
        ? (targetPath) => resolveChatImagePath(targetPath, store)
        : undefined
    case 'document-folder':
      return operation === 'import-into'
        ? (targetPath) => resolveDocumentFolderPath(targetPath, fileAccess.documentPath)
        : undefined
    case 'project-folder-link':
      return operation === 'list'
        ? (targetPath) =>
            // Why project roots only: Orca's floating folder is not a project a link can lead out of.
            resolveProjectFolderLinkPath(targetPath, (path) => resolveAuthorizedPath(path, store))
        : undefined
  }
}

/** Declared access adds paths beyond project roots without refusing paths the default check allows. */
export async function resolveLocalRequestPath(
  targetPath: string,
  access: unknown,
  store: RuntimeStore,
  operation: LocalRequestOperation
): Promise<string> {
  // Rename operates on link entries, not their resolved targets.
  const options = { preserveSymlink: operation === 'rename-from' || operation === 'rename-to' }
  const fileAccess = parseLocalFileAccess(access)
  const kindRule = fileAccess && declaredKindRule(fileAccess, operation, store)
  if (!fileAccess || !kindRule) {
    return resolveDesktopAuthorizedPath(targetPath, store, options)
  }
  if (typeof targetPath !== 'string') {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  // Expand home-relative user-file paths before project authorization so cwd inside a root never hijacks `~/...`.
  const effectiveTargetPath =
    fileAccess.kind === 'user-file' ? expandIfHomeRelativePath(targetPath) : targetPath
  // Device names must be refused before any automatic load, even inside projects.
  const automaticLoad = fileAccess.kind === 'document-resource' || fileAccess.kind === 'chat-image'
  if (automaticLoad && isRefusedAutomaticLoadPath(resolve(effectiveTargetPath))) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  // The default textual root check refuses outside paths without contacting shares.
  const insideRoots = await resolveDesktopAuthorizedPath(effectiveTargetPath, store, options).catch(
    () => undefined
  )
  if (insideRoots === undefined) {
    return kindRule(effectiveTargetPath)
  }
  if (automaticLoad && isRefusedAutomaticLoadPath(insideRoots)) {
    throw new Error(PATH_ACCESS_DENIED_MESSAGE)
  }
  return insideRoots
}

/** Opened documents may rename anywhere and undo from there; other renames keep ordinary root checks. */
export async function resolveLocalRenamePaths(
  oldPath: string,
  newPath: string,
  access: unknown,
  store: RuntimeStore
): Promise<{ from: string; to: string }> {
  const fileAccess = parseLocalFileAccess(access)
  const renameAccess =
    fileAccess?.kind === 'document-folder' && isOpenedDocument(oldPath, fileAccess.documentPath)
      ? USER_FILE_ACCESS
      : undefined
  return {
    from: await resolveLocalRequestPath(oldPath, renameAccess, store, 'rename-from'),
    to: await resolveLocalRequestPath(newPath, renameAccess, store, 'rename-to')
  }
}

export function resolveLocalFileRequestPath(
  targetPath: string,
  access: unknown,
  store: RuntimeStore
): Promise<string> {
  return resolveLocalRequestPath(targetPath, access, store, 'read')
}

/** Folder listings accept only project-folder-link access beyond project roots. */
export function resolveLocalListRequestPath(
  targetPath: string,
  access: unknown,
  store: RuntimeStore
): Promise<string> {
  return resolveLocalRequestPath(targetPath, access, store, 'list')
}

export function resolveLocalWriteRequestPath(
  targetPath: string,
  access: unknown,
  store: RuntimeStore
): Promise<string> {
  return resolveLocalRequestPath(targetPath, access, store, 'write')
}
