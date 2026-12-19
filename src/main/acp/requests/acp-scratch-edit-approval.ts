// Security boundary: auto-approve accept-edits file edits only when every target resolves strictly inside this chat's own scratch folder.
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, relative, resolve, sep } from 'node:path'
import type { RequestPermissionRequest } from '../generated/acp-protocol.generated'
import {
  isDescendantOrEqualAsync,
  isENOENT
} from '../../filesystem/local-file-io/filesystem-path-containment'
import { realFolderUnderRoot } from '../../filesystem/real-folder-under-root'

const SENSITIVE_SEGMENTS = new Set(['.git', '.ssh'])
const ALLOWED_EDIT_TOOLS = new Set(['write_file', 'patch'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Collects every file path an ACP single-file edit permission request touches; fails closed on unknown shapes. */
function collectEditTargetPaths(request: RequestPermissionRequest): string[] | null {
  const { toolCall } = request
  if (toolCall.kind !== 'edit') {
    return null
  }
  const rawInput = toolCall.rawInput
  if (
    !isRecord(rawInput) ||
    typeof rawInput.tool !== 'string' ||
    !ALLOWED_EDIT_TOOLS.has(rawInput.tool)
  ) {
    return null
  }
  const args = isRecord(rawInput.arguments) ? rawInput.arguments : null
  if (!args || 'patch' in args || 'paths' in args) {
    return null
  }
  if (typeof args.path !== 'string' || !args.path.trim()) {
    return null
  }
  const paths: string[] = [args.path]
  let hasDiffTarget = false
  if (toolCall.content) {
    for (const item of toolCall.content) {
      if (item.type === 'diff') {
        if (typeof item.path !== 'string' || !item.path.trim()) {
          return null
        }
        hasDiffTarget = true
        paths.push(item.path)
      }
    }
  }
  if (toolCall.locations) {
    for (const location of toolCall.locations) {
      if (typeof location.path !== 'string' || !location.path.trim()) {
        return null
      }
      paths.push(location.path)
    }
  }
  if (
    !hasDiffTarget ||
    paths.some((target) => target.includes('\0') || target.split(/[\\/]/).includes('..'))
  ) {
    return null
  }
  return paths
}

async function canonicalScratchRoot(scratchFolder: string): Promise<string | null> {
  try {
    const parentStats = await lstat(dirname(scratchFolder))
    const folderStats = await lstat(scratchFolder)
    if (
      parentStats.isSymbolicLink() ||
      folderStats.isSymbolicLink() ||
      !parentStats.isDirectory() ||
      !folderStats.isDirectory()
    ) {
      return null
    }
    return await realpath(scratchFolder)
  } catch {
    return null
  }
}

function hasUnsafeSegment(segments: readonly string[]): boolean {
  return segments.some((segment) => {
    if (!segment || segment === '.' || segment === '..' || segment.includes(':')) {
      return true
    }
    const normalized = segment.replace(/[. ]+$/u, '').toLowerCase()
    return SENSITIVE_SEGMENTS.has(normalized)
  })
}

async function isPathStrictlyInsideScratchFolder(
  resolvedTarget: string,
  scratchFolder: string,
  realRoot: string
): Promise<boolean> {
  let probe = resolvedTarget
  const tailReversed: string[] = []
  let existingStat: Awaited<ReturnType<typeof lstat>>
  while (true) {
    try {
      existingStat = await lstat(probe)
      break
    } catch (error) {
      if (!isENOENT(error)) {
        return false
      }
      const parent = dirname(probe)
      if (parent === probe) {
        return false
      }
      tailReversed.push(basename(probe))
      probe = parent
    }
  }
  if (existingStat.isSymbolicLink()) {
    return false
  }
  const tail = tailReversed.toReversed()
  // Reject hardlinks (nlink > 1) so an alias inside scratch cannot write through to an outside file.
  if (
    tail.length === 0
      ? !existingStat.isFile() || existingStat.nlink !== 1
      : !existingStat.isDirectory()
  ) {
    return false
  }
  try {
    const realExisting = await realpath(probe)
    if (!(await isDescendantOrEqualAsync(realExisting, realRoot))) {
      return false
    }
    if (tail.length === 0 && realExisting === realRoot) {
      return false
    }
    const existingDir = tail.length === 0 ? dirname(realExisting) : realExisting
    const relDir = relative(realRoot, existingDir)
    if (relDir === '..' || relDir.startsWith(`..${sep}`)) {
      return false
    }
    const dirSegments = relDir ? relDir.split(sep).filter(Boolean) : []
    if (
      dirSegments.length > 0 &&
      (await realFolderUnderRoot(scratchFolder, realRoot, dirSegments)) !== 'real'
    ) {
      return false
    }
    const checkedSegments =
      tail.length === 0 ? [...dirSegments, basename(realExisting)] : [...dirSegments, ...tail]
    return checkedSegments.length > 0 && !hasUnsafeSegment(checkedSegments)
  } catch {
    return false
  }
}

/** True only when an ACP edit permission request touches regular/new files strictly inside this chat's scratch folder. */
export async function isAcpEditInsideScratchFolder(
  request: RequestPermissionRequest,
  target: { scratchFolder: string; cwd: string }
): Promise<boolean> {
  const paths = collectEditTargetPaths(request)
  if (!paths) {
    return false
  }
  const realRoot = await canonicalScratchRoot(target.scratchFolder)
  if (!realRoot) {
    return false
  }
  const uniqueResolved = [...new Set(paths.map((path) => resolve(target.cwd, path)))]
  for (const resolvedPath of uniqueResolved) {
    if (!(await isPathStrictlyInsideScratchFolder(resolvedPath, target.scratchFolder, realRoot))) {
      return false
    }
  }
  return true
}
