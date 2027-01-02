import { basename, dirname, join, resolve } from 'node:path'
import {
  nativeSkillPathSemantics,
  skillPathInside,
  skillPathsEqual
} from '#shared/skills/paths/skill-path-containment'
import type { BundledSkillOp } from '#shared/skills/bundled/bundled-skill-plan'
import type { SkillInstallProviderId } from '#shared/skills/installation/skill-install-providers'
import type { ResolvedSkillInstallDestination } from '../install/skill-install-destinations'
import {
  resolveSkillProviderDestinations,
  type SkillProviderRootOverrides
} from '../providers/skill-provider-destinations'
import type { BundledSkillFilesystem } from './bundled-skill-filesystem'

export type BundledSkillTargetRoot = {
  role: 'shared' | 'agent'
  /** Literal spelling: what locks key on and what the user sees. */
  path: string
  /** Real path, resolved through the nearest existing ancestor. */
  realPath: string
  agents: SkillInstallProviderId[]
}

export type BundledSkillTargetRequest = {
  /** Resolved by `resolveSkillInstallDestination` from the runtime's install authority. */
  destination: Pick<
    ResolvedSkillInstallDestination,
    'scope' | 'homeDirectory' | 'workspaceDirectory'
  >
  /** Detected or `--agent` agents; empty means the shared root only (`--agent universal`). */
  agents: readonly SkillInstallProviderId[]
  /** Agents the user named explicitly with `--agent`; a fresh workspace gets their destination. */
  explicitAgents?: readonly SkillInstallProviderId[]
  /** From `resolveSkillProviderRoots` (`CLAUDE_CONFIG_DIR`, `GROK_HOME`, Orca's Claude profile). */
  providerRootOverrides?: SkillProviderRootOverrides
}

export function bundledSkillPathKey(path: string): string {
  const normalized = resolve(path)
  return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized
}

/** Missing tails are re-attached, so a root not created yet still resolves through linked parents. */
export async function resolveBundledSkillRealPath(
  filesystem: BundledSkillFilesystem,
  path: string
): Promise<string> {
  const missing: string[] = []
  for (let current = resolve(path); ; current = dirname(current)) {
    const real = await filesystem.realpath(current)
    if (real !== null) {
      return join(real, ...missing.toReversed())
    }
    if (dirname(current) === current) {
      return resolve(path)
    }
    missing.push(basename(current))
  }
}

export function bundledSkillScopeRoot(
  destination: BundledSkillTargetRequest['destination']
): string | undefined {
  return destination.scope === 'global' ? destination.homeDirectory : destination.workspaceDirectory
}

/** Deduplicate roots by real folder so linked provider homes cannot plan the same target twice; shared root comes first. */
export async function resolveBundledSkillTargets(
  request: BundledSkillTargetRequest,
  filesystem: BundledSkillFilesystem
): Promise<BundledSkillTargetRoot[]> {
  const { scope, homeDirectory, workspaceDirectory } = request.destination
  const scopeRoot = bundledSkillScopeRoot(request.destination)
  if (!scopeRoot) {
    throw new Error('skill-install-workspace-required')
  }
  const workspaceRealPath =
    scope === 'workspace' ? await resolveBundledSkillRealPath(filesystem, scopeRoot) : null
  const sharedPath = join(scopeRoot, '.agents', 'skills')
  const candidates: { role: 'shared' | 'agent'; path: string; agents: SkillInstallProviderId[] }[] =
    [{ role: 'shared', path: sharedPath, agents: [] }]
  for (const destination of resolveSkillProviderDestinations({
    scope,
    homeDirectory,
    ...(workspaceDirectory ? { workspaceDirectory } : {}),
    detectedProviders: request.agents,
    ...(request.providerRootOverrides
      ? { providerRootOverrides: request.providerRootOverrides }
      : {})
  })) {
    if (destination.readsCanonicalRoot) {
      candidates[0].agents.push(destination.provider)
      continue
    }
    // Project scope creates links only in agent folders that already exist, except an agent
    // the user explicitly selected for this fresh workspace.
    if (
      scope === 'workspace' &&
      (await filesystem.realpath(destination.rootPath)) === null &&
      !request.explicitAgents?.includes(destination.provider)
    ) {
      continue
    }
    candidates.push({ role: 'agent', path: destination.rootPath, agents: [destination.provider] })
  }

  const roots = new Map<string, BundledSkillTargetRoot>()
  const semantics = nativeSkillPathSemantics()
  for (const candidate of candidates) {
    const realPath = await resolveBundledSkillRealPath(filesystem, candidate.path)
    if (
      workspaceRealPath !== null &&
      !skillPathsEqual(workspaceRealPath, realPath, semantics) &&
      !skillPathInside(workspaceRealPath, realPath, semantics)
    ) {
      continue
    }
    const existing = roots.get(bundledSkillPathKey(realPath))
    if (existing) {
      existing.agents.push(...candidate.agents)
      continue
    }
    roots.set(bundledSkillPathKey(realPath), { ...candidate, realPath })
  }
  return [...roots.values()]
}

/** Whether the link at `path` resolves to `realPath`, or names it, as Orca's links to the shared slot do. */
export async function linkPointsAt(
  filesystem: BundledSkillFilesystem,
  path: string,
  link: { target: string; linked: string | null },
  realPath: string
): Promise<boolean> {
  const key = bundledSkillPathKey(realPath)
  if (link.linked !== null && bundledSkillPathKey(link.linked) === key) {
    return true
  }
  const named = resolve(await resolveBundledSkillRealPath(filesystem, dirname(path)), link.target)
  const slot = join(await resolveBundledSkillRealPath(filesystem, dirname(named)), basename(named))
  return bundledSkillPathKey(slot) === key
}

/** Former placements a kept external link to `target` may retire: not the target, a folder holding it, or a forward. */
export async function retirableBesideLink(
  filesystem: BundledSkillFilesystem,
  target: string,
  placements: NonNullable<BundledSkillOp['previous']>
): Promise<NonNullable<BundledSkillOp['previous']>> {
  const semantics = nativeSkillPathSemantics()
  const retirable: NonNullable<BundledSkillOp['previous']>[number][] = []
  for (const placement of placements) {
    if (placement.forward) {
      continue
    }
    const realPath = await filesystem.realpath(placement.path)
    const holdsTarget =
      realPath !== null &&
      (skillPathsEqual(realPath, target, semantics) || skillPathInside(realPath, target, semantics))
    if (!holdsTarget) {
      retirable.push(placement)
    }
  }
  return retirable
}
