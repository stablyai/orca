import { lstat, readlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  nativeSkillPathSemantics,
  normalizedSkillPath,
  skillPathInside
} from '../../../shared/skills/paths/skill-path-containment'
import type { SkillPlacementResult } from '../../../shared/skills/installation/skill-install-contract'
import { nativeBundledSkillFilesystem } from '../bundled-skill-install/bundled-skill-filesystem'
import {
  linkPointsAt,
  resolveBundledSkillRealPath
} from '../bundled-skill-install/bundled-skill-targets'
import type { SkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import type { SkillInstallReceiptV1 } from '../transaction-state/skill-install-provenance'

// Native-only call site: these placements are always the process's own paths.
function normalizedPath(path: string): string {
  return normalizedSkillPath(path, nativeSkillPathSemantics())
}

function pathInside(root: string, path: string): boolean {
  return skillPathInside(root, path, nativeSkillPathSemantics())
}

/** Whether the link's own text names `path`, following links in parent folders but not at `path` itself. */
export async function linkNamesPath(link: string, path: string): Promise<boolean> {
  const target = await readlink(link).catch(() => null)
  if (!target) {
    return false
  }
  const parent = await resolveBundledSkillRealPath(nativeBundledSkillFilesystem, dirname(path))
  return linkPointsAt(
    nativeBundledSkillFilesystem,
    link,
    { target, linked: null },
    join(parent, basename(path))
  )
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
  const stat = await lstat(input.placement.path).catch(() => null)
  if (!stat) {
    return false
  }
  if (input.placement.topology === 'provider-alias') {
    return stat.isSymbolicLink() && linkNamesPath(input.placement.path, input.receipt.canonicalPath)
  }
  if (!stat.isDirectory()) {
    return false
  }
  const observed = await input.filesystem
    .observeSkill(input.placement.path, input.receipt.fileModes)
    .catch(() => null)
  return observed?.observedDigest === input.receipt.packageDigest
}
