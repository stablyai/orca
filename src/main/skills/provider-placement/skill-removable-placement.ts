import { lstat, readlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import {
  nativeSkillPathSemantics,
  normalizedSkillPath,
  skillPathInside
} from '../../../shared/skills/paths/skill-path-containment'
import type { SkillPlacementResult } from '../../../shared/skills/installation/skill-install-contract'
import type {
  SkillFilesystemEntryKind,
  SkillInstallFilesystem
} from '../filesystem/skill-install-filesystem'
import type { SkillInstallReceiptV1 } from '../transaction-state/skill-install-provenance'

// Native-only call site: these placements are always the process's own paths.
function normalizedPath(path: string): string {
  return normalizedSkillPath(path, nativeSkillPathSemantics())
}

function pathInside(root: string, path: string): boolean {
  return skillPathInside(root, path, nativeSkillPathSemantics())
}

async function aliasTargetsCanonical(path: string, canonicalPath: string): Promise<boolean> {
  const target = await readlink(path).catch(() => null)
  return Boolean(
    target && normalizedPath(resolve(dirname(path), target)) === normalizedPath(canonicalPath)
  )
}

async function inspectPlacementKind(
  path: string,
  filesystem: SkillInstallFilesystem
): Promise<SkillFilesystemEntryKind> {
  if (filesystem.inspectPaths) {
    const inspections = await filesystem.inspectPaths([path])
    return inspections.get(path)?.kind ?? 'missing'
  }
  const stat = await lstat(path).catch(() => null)
  if (!stat) {
    return 'missing'
  }
  if (stat.isSymbolicLink()) {
    return 'symlink'
  }
  return stat.isDirectory() ? 'directory' : 'other'
}

export async function isRemovableSkillPlacement(input: {
  placement: SkillPlacementResult
  receipt: SkillInstallReceiptV1
  allowedProviderRoots: readonly string[]
  filesystem: SkillInstallFilesystem
}): Promise<boolean> {
  if (
    input.placement.topology === 'canonical-copy' ||
    input.placement.status === 'failed' ||
    input.placement.status === 'skipped'
  ) {
    return false
  }
  if (
    !input.allowedProviderRoots.some(
      (root) =>
        pathInside(root, input.placement.path) &&
        normalizedPath(input.placement.path) ===
          normalizedPath(join(root, basename(input.receipt.canonicalPath)))
    )
  ) {
    return false
  }
  if (input.placement.topology === 'provider-alias' && input.filesystem.aliasTargets) {
    return input.filesystem.aliasTargets(input.receipt.canonicalPath, input.placement.path)
  }
  const kind = await inspectPlacementKind(input.placement.path, input.filesystem)
  if (kind === 'missing') {
    return false
  }
  if (input.placement.topology === 'provider-alias') {
    return (
      kind === 'symlink' &&
      aliasTargetsCanonical(input.placement.path, input.receipt.canonicalPath)
    )
  }
  if (kind !== 'directory') {
    return false
  }
  const observed = await input.filesystem
    .observeSkill(input.placement.path, input.receipt.fileModes)
    .catch(() => null)
  return observed?.observedDigest === input.receipt.packageDigest
}
