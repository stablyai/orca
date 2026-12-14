import { posix, resolve } from 'node:path'
import { realpathWithoutArchiveLock } from '../asar-transparent-fs'
import { wslUncDriveFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  parseWslUncPath,
  toLinuxPath,
  toWindowsWslDrivePath,
  wslUncPathToLinux
} from '../../../shared/file-access/wsl-paths'
import { isWindowsAbsolutePathLike } from '../../../shared/file-access/cross-platform-path'
import { resolveWslGuestRealDirAsync } from '../../wsl/filesystem/unc-path-access'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isDescendantOrEqual } from './filesystem-path-containment'

export type WorkspaceFileRoot = {
  workspaceId: string
  executionHostId: ExecutionHostId
  rootPath: string
}

export function isUnrelatedWslWorkspaceRoot(
  candidateRootPath: string,
  selectedRootPath: string,
  selectedFilePath: string
): boolean {
  if (process.platform !== 'win32') {
    return false
  }

  const candidate = parseWslUncPath(candidateRootPath)
  if (!candidate) {
    return false
  }
  if (toWindowsWslDrivePath(candidate.linuxPath)) {
    return false
  }
  const selectedDistro =
    parseWslUncPath(selectedRootPath)?.distro ?? parseWslUncPath(selectedFilePath)?.distro
  if (selectedDistro) {
    return selectedDistro.toLowerCase() !== candidate.distro.toLowerCase()
  }

  // Drvfs UNC roots can alias a local path without touching their distro.
  return true
}

type RegularFileMetadata = {
  isDirectory: boolean
  isFile?: boolean
}

export function hasPositiveRegularFileMetadata(metadata: RegularFileMetadata): boolean {
  return metadata.isDirectory === false && metadata.isFile === true
}

export async function isCanonicalFileInsideWorkspace(
  filePath: string,
  workspaceRootPath: string,
  otherWorkspaceRootPaths: readonly string[] = []
): Promise<boolean> {
  try {
    const wslDistro =
      process.platform === 'win32'
        ? (parseWslUncPath(workspaceRootPath)?.distro ?? parseWslUncPath(filePath)?.distro)
        : undefined
    const canonicalize = (path: string) => canonicalizeWorkspacePath(path, wslDistro)
    const [canonicalFilePath, canonicalRootPath] = await Promise.all([
      canonicalize(filePath),
      canonicalize(workspaceRootPath)
    ])
    if (
      !canonicalFilePath ||
      !canonicalRootPath ||
      !isCanonicalDescendant(canonicalFilePath, canonicalRootPath, wslDistro)
    ) {
      return false
    }

    for (const otherRootPath of otherWorkspaceRootPaths) {
      if (isUnrelatedWslWorkspaceRoot(otherRootPath, workspaceRootPath, filePath)) {
        continue
      }
      const canonicalOtherRoot = await canonicalize(otherRootPath).catch(() => null)
      if (
        canonicalOtherRoot &&
        isCanonicalDescendant(canonicalFilePath, canonicalOtherRoot, wslDistro)
      ) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

export async function isCanonicalFileOwnedByWorkspace(
  filePath: string,
  selectedWorkspace: WorkspaceFileRoot,
  workspaceRoots: readonly WorkspaceFileRoot[]
): Promise<boolean> {
  try {
    const wslDistro =
      process.platform === 'win32'
        ? (parseWslUncPath(selectedWorkspace.rootPath)?.distro ?? parseWslUncPath(filePath)?.distro)
        : undefined
    const canonicalize = (path: string) => canonicalizeWorkspacePath(path, wslDistro)
    const [canonicalFilePath, canonicalSelectedRoot] = await Promise.all([
      canonicalize(filePath),
      canonicalize(selectedWorkspace.rootPath)
    ])
    if (
      !canonicalFilePath ||
      !canonicalSelectedRoot ||
      !isCanonicalDescendant(canonicalFilePath, canonicalSelectedRoot, wslDistro)
    ) {
      return false
    }

    const containingRoots = await Promise.all(
      [selectedWorkspace, ...workspaceRoots]
        .filter(
          (workspace) =>
            workspace.executionHostId === selectedWorkspace.executionHostId &&
            !isUnrelatedWslWorkspaceRoot(workspace.rootPath, selectedWorkspace.rootPath, filePath)
        )
        .map(async (workspace) => {
          const canonicalRoot = await canonicalize(workspace.rootPath).catch(() => null)
          return canonicalRoot && isCanonicalDescendant(canonicalFilePath, canonicalRoot, wslDistro)
            ? { identity: workspaceIdentity(workspace), canonicalRoot }
            : null
        })
    )
    const roots = containingRoots.filter(
      (workspace): workspace is { identity: string; canonicalRoot: string } => workspace !== null
    )
    const identitiesByCanonicalRoot = new Map<string, Set<string>>()
    for (const root of roots) {
      const key = canonicalPathKey(root.canonicalRoot, wslDistro)
      const identities = identitiesByCanonicalRoot.get(key) ?? new Set<string>()
      identities.add(root.identity)
      identitiesByCanonicalRoot.set(key, identities)
    }
    if ([...identitiesByCanonicalRoot.values()].some((identities) => identities.size > 1)) {
      return false
    }

    const deepestRoot = roots.reduce(
      (deepest, root) =>
        deepest === null || root.canonicalRoot.length > deepest.canonicalRoot.length
          ? root
          : deepest,
      null as (typeof roots)[number] | null
    )
    return deepestRoot?.identity === workspaceIdentity(selectedWorkspace)
  } catch {
    return false
  }
}

async function canonicalizeWslPath(path: string, distro: string): Promise<string | null> {
  const linuxPath = parseWslUncPath(path) ? wslUncPathToLinux(path, distro) : toLinuxPath(path)
  if (!linuxPath?.startsWith('/')) {
    return null
  }
  const canonicalPath = await resolveWslGuestRealDirAsync(distro, linuxPath)
  if (!canonicalPath) {
    return null
  }
  const resolvedPath = posix.resolve(canonicalPath)
  const drivePath = toWindowsWslDrivePath(resolvedPath)
  return drivePath ? resolve(await realpathWithoutArchiveLock(drivePath)) : resolvedPath
}

async function canonicalizeWorkspacePath(path: string, wslDistro?: string): Promise<string | null> {
  const drivePath = wslUncDriveFsPath(path)
  if (drivePath) {
    return resolve(await realpathWithoutArchiveLock(drivePath))
  }
  if (wslDistro) {
    return canonicalizeWslPath(path, wslDistro)
  }
  return resolve(await realpathWithoutArchiveLock(path))
}

function isCanonicalDescendant(target: string, base: string, wslDistro?: string): boolean {
  if (isWindowsAbsolutePathLike(target) || isWindowsAbsolutePathLike(base)) {
    return (
      isWindowsAbsolutePathLike(target) &&
      isWindowsAbsolutePathLike(base) &&
      isDescendantOrEqual(target, base)
    )
  }
  if (wslDistro) {
    const relativePath = posix.relative(base, target)
    return (
      relativePath === '' ||
      (relativePath !== '..' && !relativePath.startsWith('../') && !posix.isAbsolute(relativePath))
    )
  }
  return isDescendantOrEqual(target, base)
}

function workspaceIdentity(workspace: WorkspaceFileRoot): string {
  return JSON.stringify([workspace.workspaceId, workspace.executionHostId])
}

function canonicalPathKey(path: string, wslDistro?: string): string {
  if (isWindowsAbsolutePathLike(path)) {
    const canonicalPath = resolve(path)
    return process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath
  }
  if (wslDistro) {
    return posix.resolve(path)
  }
  const canonicalPath = resolve(path)
  return process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath
}
