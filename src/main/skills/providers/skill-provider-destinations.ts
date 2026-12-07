import { join, resolve } from 'node:path'
import {
  isSkillInstallProviderId,
  SKILL_INSTALL_PROVIDERS,
  type SkillInstallProviderId
} from '../../../shared/skills/installation/skill-install-providers'

export type SkillProviderDestination = {
  provider: SkillInstallProviderId
  readsCanonicalRoot: boolean
  rootPath: string
}

export type SkillProviderRootOverrides = Partial<Record<SkillInstallProviderId, string>>

function normalizedPath(path: string): string {
  const normalized = resolve(path)
  return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized
}

export function providersShareDefaultSkillRoot(
  scope: 'global' | 'workspace',
  first: SkillInstallProviderId,
  second: SkillInstallProviderId
): boolean {
  if (first === second) {
    return true
  }
  const firstEntry = SKILL_INSTALL_PROVIDERS.find((provider) => provider.id === first)
  const secondEntry = SKILL_INSTALL_PROVIDERS.find((provider) => provider.id === second)
  const firstSegments =
    scope === 'global' ? firstEntry?.globalSegments : firstEntry?.workspaceSegments
  const secondSegments =
    scope === 'global' ? secondEntry?.globalSegments : secondEntry?.workspaceSegments
  return (
    firstSegments !== null &&
    secondSegments !== null &&
    firstSegments !== undefined &&
    secondSegments !== undefined &&
    firstSegments.length === secondSegments.length &&
    firstSegments.every((segment, index) => segment === secondSegments[index])
  )
}

export function resolveSkillProviderDestinations(input: {
  scope: 'global' | 'workspace'
  homeDirectory: string
  workspaceDirectory?: string
  detectedProviders: readonly string[]
  providerRootOverrides?: SkillProviderRootOverrides
}): SkillProviderDestination[] {
  const detected = new Set(input.detectedProviders.filter(isSkillInstallProviderId))
  const scopeRoot = input.scope === 'global' ? input.homeDirectory : input.workspaceDirectory
  if (!scopeRoot) {
    throw new Error('skill-install-workspace-required')
  }
  const destinations: SkillProviderDestination[] = []
  const canonicalRoot = join(scopeRoot, '.agents', 'skills')
  const claimedPlacementRoots = new Map<string, { overridden: boolean }>()
  for (const provider of SKILL_INSTALL_PROVIDERS) {
    if (!detected.has(provider.id)) {
      continue
    }
    const segments = input.scope === 'global' ? provider.globalSegments : provider.workspaceSegments
    const overriddenRoot =
      input.scope === 'global' ? input.providerRootOverrides?.[provider.id] : undefined
    const rootPath = overriddenRoot
      ? overriddenRoot
      : segments
        ? join(scopeRoot, ...segments)
        : canonicalRoot
    const readsCanonicalRoot = normalizedPath(rootPath) === normalizedPath(canonicalRoot)
    if (!readsCanonicalRoot) {
      const normalizedRoot = normalizedPath(rootPath)
      const existingClaim = claimedPlacementRoots.get(normalizedRoot)
      if (existingClaim) {
        // Providers declaring identical default segments (e.g. codebuddy and codebuddy-cn sharing
        // workspace .codebuddy/skills) share one placement root; override-induced collisions fail.
        if (existingClaim.overridden || Boolean(overriddenRoot)) {
          throw new Error('skill-install-provider-root-collision')
        }
        continue
      }
      claimedPlacementRoots.set(normalizedRoot, { overridden: Boolean(overriddenRoot) })
    }
    destinations.push({ provider: provider.id, readsCanonicalRoot, rootPath })
  }
  return destinations
}
