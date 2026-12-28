import { posix as pathPosix, win32 as pathWin32 } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  SkillDeleteBlockReason,
  SkillDeletePlan,
  SkillDeletePlanEntry,
  SkillDeleteRequest,
  SkillDeleteTargetSkill
} from '../../../shared/skills/deletion/skill-delete-contract'
import {
  normalizedSkillPath,
  type SkillPathSemantics
} from '../../../shared/skills/paths/skill-path-containment'
import {
  enumerateSkillPlacementCandidates,
  requireEnumerableFilesystem,
  type SkillPlacementCandidate
} from './skill-delete-placement-enumeration'
import {
  blockedCanonicalReason,
  classifySkillPlacement,
  isSkillDeleteFresh,
  owningSkillRoot,
  type ClassifiedPlacement,
  type SkillDeleteGuardContext
} from './skill-delete-placement-guards'
import { enclosingSkillsIn, keptWithChangedSkills } from './skill-delete-nested-skills'
import { buildSkillDeleteRootSet } from './skill-delete-roots'
import { stablePathId } from '../discovery/skill-discovery-classification'
import type { ResolvedSkillDiscoveryTarget } from '../discovery/skill-discovery-target'
import type { SkillInstallFilesystem } from '../filesystem/skill-install-filesystem'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import type { SkillScanRoot } from '../discovery/skill-discovery-sources'

type IndexedSkillPlacement = { candidate: SkillPlacementCandidate; ordinal: number }

/** Deduplicate overlapping or linked roots or the second stage rename fails and rolls the skill back. */
function dedupePlacements(
  placements: readonly ClassifiedPlacement[],
  realRootPaths: ReadonlyMap<SkillScanRoot, string>,
  semantics: SkillPathSemantics
): ClassifiedPlacement[] {
  const api = semantics.sep === '\\' ? pathWin32 : pathPosix
  const seen = new Set<string>()
  return placements.filter(({ path, root }) => {
    const realRootPath = realRootPaths.get(root) ?? root.path
    const key = normalizedSkillPath(
      api.join(realRootPath, api.relative(root.path, path)),
      semantics
    )
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

function blockedEntry(
  skill: Pick<SkillDeleteTargetSkill, 'id' | 'name'>,
  canonicalPath: string,
  blocked: SkillDeleteBlockReason
): SkillDeletePlanEntry {
  return { id: skill.id, name: skill.name, canonicalPath, placements: [], blocked }
}

export type SkillDeletePlanInput = {
  request: SkillDeleteRequest
  target: ResolvedSkillDiscoveryTarget
  repos: readonly Repo[]
  providerRootOverrides?: SkillProviderRootOverrides
  filesystem: SkillInstallFilesystem
  homeDir?: string
}

/** The plan plus what execution needs but the wire contract must not carry. */
export type ResolvedSkillDeletePlan = {
  plan: SkillDeletePlan
  semantics: SkillPathSemantics
  toFilesystemPath: (path: string) => string
  /** Roots a placement can sit in; plugin roots only guard and are never moved from. */
  placementRootPaths: string[]
  placementRoots: Map<string, ClassifiedPlacement[]>
}

/** Enumerate once per batch through the same path for preview/delete so promised removals match execution. */
export async function buildSkillDeletePlan(
  input: SkillDeletePlanInput
): Promise<ResolvedSkillDeletePlan> {
  const { roots, semantics, toFilesystemPath } = await buildSkillDeleteRootSet({
    target: input.target,
    repos: input.repos,
    ...(input.providerRootOverrides ? { providerRootOverrides: input.providerRootOverrides } : {}),
    ...(input.homeDir ? { homeDir: input.homeDir } : {})
  })
  // Authorize all discovery roots before inspection; WSL install-provider roots are narrower. This independent containment check does not replace the shared path guard.
  input.filesystem.authorizeRoots?.(roots.map((root) => toFilesystemPath(root.path)))

  const api = semantics.sep === '\\' ? pathWin32 : pathPosix
  // Compare canonical paths against realpath roots; literal roots misclassify symlinked homes and macOS /tmp as unowned.
  const context: SkillDeleteGuardContext = { semantics, roots }
  const canonicalContext: SkillDeleteGuardContext = {
    semantics,
    roots: await resolvedRoots(roots, input.filesystem, toFilesystemPath)
  }
  const realRootPaths = new Map(
    roots.map((root, index) => [root, canonicalContext.roots[index].path] as const)
  )
  const requested = input.request.skills
  // Inspect only owned paths; asking the guest about outside paths would throw before returning unowned.
  const inspectable = requested.filter(
    (skill) => owningSkillRoot(api.dirname(skill.skillFilePath), context) !== null
  )
  const inspections = await inspectRequestedSkillFiles(
    inspectable,
    input.filesystem,
    toFilesystemPath
  )
  const candidates = await enumerateSkillPlacementCandidates({
    roots,
    filesystem: input.filesystem,
    semantics,
    toFilesystemPath
  })

  const candidatesByFile = new Map<string, IndexedSkillPlacement[]>()
  const candidatesByDirectory = new Map<string, IndexedSkillPlacement[]>()
  for (const [ordinal, candidate] of candidates.entries()) {
    const isDirectoryAlias = candidate.entryKind === 'symlink'
    const identity = isDirectoryAlias ? candidate.directoryRealpath : candidate.skillFileRealpath
    if (!identity) {
      continue
    }
    const index = isDirectoryAlias ? candidatesByDirectory : candidatesByFile
    const key = normalizedSkillPath(identity, semantics)
    const bucket = index.get(key) ?? []
    bucket.push({ candidate, ordinal })
    index.set(key, bucket)
  }

  const placementRoots = new Map<string, ClassifiedPlacement[]>()
  const planRemoval = (
    skill: Pick<SkillDeleteTargetSkill, 'id' | 'name'>,
    canonicalPath: string
  ): SkillDeletePlanEntry => {
    const blocked = blockedCanonicalReason(api.dirname(canonicalPath), canonicalContext)
    if (blocked) {
      return blockedEntry(skill, canonicalPath, blocked)
    }
    const placements = dedupePlacements(
      [
        ...(candidatesByFile.get(normalizedSkillPath(canonicalPath, semantics)) ?? []),
        ...(candidatesByDirectory.get(normalizedSkillPath(api.dirname(canonicalPath), semantics)) ??
          [])
      ]
        .sort((left, right) => left.ordinal - right.ordinal)
        .map(({ candidate }) => classifySkillPlacement(candidate, canonicalPath, context))
        .filter((placement): placement is ClassifiedPlacement => placement !== null),
      realRootPaths,
      semantics
    )
    if (placements.length === 0) {
      return blockedEntry(skill, canonicalPath, 'unowned')
    }
    placementRoots.set(skill.id, placements)
    return {
      id: skill.id,
      name: skill.name,
      canonicalPath,
      placements: placements.map(({ path, kind, rootLabel }) => ({ path, kind, rootLabel }))
    }
  }
  const planned = requested.map((skill): SkillDeletePlanEntry => {
    const inspection = inspections.get(skill.skillFilePath)
    if (!inspection) {
      return blockedEntry(skill, skill.skillFilePath, 'unowned')
    }
    const canonicalPath = inspection.realpath
    if (!canonicalPath || inspection.kind === 'missing') {
      return blockedEntry(skill, skill.skillFilePath, 'missing')
    }
    if (!isSkillDeleteFresh(skill.updatedAt, inspection.mtimeMs)) {
      return blockedEntry(skill, canonicalPath, 'stale')
    }
    return planRemoval(skill, canonicalPath)
  })

  const changedIds = await changedCopyIds(requested, planned, input.filesystem, (skill) =>
    toFilesystemPath(api.dirname(skill.skillFilePath))
  )
  const enclosingSkills = enclosingSkillsIn(planned, semantics)
  const kept = keptWithChangedSkills(
    planned.filter((entry) => entry.blocked === 'stale' || changedIds.has(entry.id)),
    enclosingSkills,
    copiesIn(requested, planned),
    semantics
  )
  const skills = planned.map((entry): SkillDeletePlanEntry => {
    if (entry.blocked || !kept.has(entry)) {
      return entry
    }
    placementRoots.delete(entry.id)
    return blockedEntry(entry, entry.canonicalPath, 'stale')
  })
  // Skills nobody selected go with the folder they are stored in, so the plan names them too.
  const known = new Set(planned.map((entry) => entry.canonicalPath))
  const nested = [...new Set(candidates.map((candidate) => candidate.skillFileRealpath))]
    .filter(
      (file): file is string =>
        file !== null &&
        !known.has(file) &&
        enclosingSkills(api.dirname(file)).some((entry) => !kept.has(entry))
    )
    .map((file) =>
      planRemoval({ id: stablePathId(file), name: api.basename(api.dirname(file)) }, file)
    )
    .filter((entry) => !entry.blocked)

  return {
    plan: { operationId: input.request.operationId, skills: [...skills, ...nested] },
    semantics,
    toFilesystemPath,
    placementRootPaths: roots
      .filter((root) => root.sourceKind !== 'plugin')
      .map((root) => root.path),
    placementRoots
  }
}

/** Ids of every copy whose row holds one that moved, changed or could not be read since it was shown. */
async function changedCopyIds(
  requested: readonly SkillDeleteTargetSkill[],
  planned: readonly SkillDeletePlanEntry[],
  filesystem: SkillInstallFilesystem,
  folderOf: (skill: SkillDeleteTargetSkill) => string
): Promise<Set<string>> {
  const copies = requested.filter((skill) => skill.folderDigest !== undefined)
  if (copies.length === 0) {
    return new Set()
  }
  const inPlace = new Set(
    planned
      .filter((entry) => !entry.blocked && stablePathId(entry.canonicalPath) === entry.id)
      .map((entry) => entry.id)
  )
  const folders = copies.filter((copy) => inPlace.has(copy.id)).map(folderOf)
  const digests = folders.length
    ? await filesystem.folderDigests?.(folders).catch(() => undefined)
    : undefined
  const changedDigests = new Set(
    copies
      .filter((copy) => !inPlace.has(copy.id) || digests?.get(folderOf(copy)) !== copy.folderDigest)
      .map((copy) => copy.folderDigest)
  )
  return new Set(
    copies.filter((copy) => changedDigests.has(copy.folderDigest)).map((copy) => copy.id)
  )
}

/** Looks up the entries of the same list row: its other copies. */
function copiesIn(
  requested: readonly SkillDeleteTargetSkill[],
  planned: readonly SkillDeletePlanEntry[]
): (entry: SkillDeletePlanEntry) => SkillDeletePlanEntry[] {
  const digestById = new Map(requested.map((skill) => [skill.id, skill.folderDigest]))
  const byDigest = new Map<string, SkillDeletePlanEntry[]>()
  for (const entry of planned) {
    const digest = digestById.get(entry.id)
    if (digest !== undefined) {
      byDigest.set(digest, [...(byDigest.get(digest) ?? []), entry])
    }
  }
  return (entry) => byDigest.get(digestById.get(entry.id) ?? '') ?? []
}

async function resolvedRoots(
  roots: readonly SkillScanRoot[],
  filesystem: SkillInstallFilesystem,
  toFilesystemPath: (path: string) => string
): Promise<SkillScanRoot[]> {
  const inspections = await filesystem
    .inspectPaths?.(roots.map((root) => toFilesystemPath(root.path)))
    .catch(() => null)
  return roots.map((root) => {
    const realpath = inspections?.get(toFilesystemPath(root.path))?.realpath
    return realpath
      ? { ...root, path: fromFilesystemPath(realpath, root.path, toFilesystemPath) }
      : root
  })
}

/** Guest realpaths use host-owned spelling; fall back to literal roots if conversion diverges. */
function fromFilesystemPath(
  realpath: string,
  literalRoot: string,
  toFilesystemPath: (path: string) => string
): string {
  return toFilesystemPath(realpath) === realpath || toFilesystemPath(literalRoot) !== literalRoot
    ? realpath
    : literalRoot
}

async function inspectRequestedSkillFiles(
  skills: readonly SkillDeleteTargetSkill[],
  filesystem: SkillInstallFilesystem,
  toFilesystemPath: (path: string) => string
): ReturnType<NonNullable<SkillInstallFilesystem['inspectPaths']>> {
  const { inspectPaths } = requireEnumerableFilesystem(filesystem)
  const paths = [...new Set(skills.map((skill) => skill.skillFilePath))]
  const raw = await inspectPaths(paths.map(toFilesystemPath))
  return new Map(
    paths.flatMap((path) => {
      const inspection = raw.get(toFilesystemPath(path))
      return inspection ? [[path, inspection] as const] : []
    })
  )
}
