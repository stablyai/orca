import {
  projectWslSkillDiscovery,
  type WslSkillDiscoveryObservation
} from './skill-discovery-wsl-observation'
import type { Repo } from '../../../shared/repository/repo-types'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillDiscoveryTarget
} from '../../../shared/skills/discovery/skills'
import { getDefaultWslDistro, getWslHomeAsync } from '../../wsl/discovery/distro-catalog'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { toLinuxPath } from '../../../shared/file-access/wsl-paths'
import { clearSkillRootScanCache, discoverSkills } from './skill-native-discovery'
import { discoverSkillObservationInWsl } from './skill-discovery-wsl'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import { stablePathId } from './skill-discovery-classification'
import { skillScanSourceKinds } from './skill-discovery-source-filter'
import { getRepoExecutionHostId } from '../../../shared/execution-host/execution-host'
import { isSkillRootUnavailableError, SkillScanCoalescer } from './skill-scan-coalescer'
import { assertWslUncPathRunning } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  stoppedWslRootsReadScopeKey,
  type StoppedWslRootsReadScope
} from './skill-discovery-stopped-wsl-roots'
import { withoutWslMovedRepos } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

// Cache whole WSL results to amortize process boots; native roots already cache, so only coalesce concurrent targets.
const WSL_RESULT_TTL_MS = 10_000
const MAX_CACHED_SKILL_TARGETS = 32

type TargetScanObservation =
  | { kind: 'native'; result: SkillDiscoveryResult }
  | { kind: 'wsl'; observation: WslSkillDiscoveryObservation }
const targetScans = new SkillScanCoalescer<TargetScanObservation>(MAX_CACHED_SKILL_TARGETS)

// Preview must not rescan Windows drives: a mapped WSL share may have stopped since discovery.
let windowsCatalog: { repos: string; skills: DiscoveredSkill[] } | undefined

export function discoveredWindowsSkill(
  id: string,
  repos: readonly Repo[]
): DiscoveredSkill | undefined {
  return windowsCatalog && windowsCatalog.repos === repoDigest(repos)
    ? windowsCatalog.skills.find((skill) => skill.id === id && skill.installed)
    : undefined
}

/** Invalidate whole-target and root scans after disk mutations. */
export function clearSkillDiscoveryCaches(): void {
  windowsCatalog = undefined
  targetScans.clear()
  clearSkillRootScanCache()
}

export type ResolvedSkillDiscoveryTarget =
  | {
      kind: 'native-host'
      cwd: string | undefined
      /** The cwd is a bot's home: its linked-project skills folder is scanned too. */
      linkedSkillsFolder?: string
      names?: string[]
      sourceKinds?: SkillDiscoveryTarget['sourceKinds']
    }
  | {
      kind: 'wsl'
      distro: string
      homeDir: string
      cwd: string | undefined
      names?: string[]
      sourceKinds?: SkillDiscoveryTarget['sourceKinds']
    }

export async function resolveSkillDiscoveryTarget(
  target: SkillDiscoveryTarget | undefined,
  options: { refuseStoppedWslDistro?: boolean } = {}
): Promise<ResolvedSkillDiscoveryTarget> {
  const projectRuntime = target?.projectRuntime
  if (projectRuntime?.status === 'repair-required') {
    throw new Error(
      `Project runtime requires repair before skill discovery: ${projectRuntime.repair.reason}`
    )
  }

  const wslRequested =
    (projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl') ||
    (!projectRuntime && target?.runtime === 'wsl')
  const wslDistro =
    projectRuntime?.status === 'resolved' && projectRuntime.runtime.kind === 'wsl'
      ? projectRuntime.runtime.distro
      : !projectRuntime && target?.runtime === 'wsl'
        ? target.wslDistro?.trim() || getDefaultWslDistro()
        : null
  if (wslRequested && !wslDistro) {
    throw new Error('No WSL distribution is available for skill discovery.')
  }
  if (!wslDistro) {
    return {
      kind: 'native-host',
      cwd: target?.cwd?.trim() || undefined,
      ...(target?.names ? { names: target.names } : {}),
      ...(target?.sourceKinds ? { sourceKinds: target.sourceKinds } : {})
    }
  }
  if (process.platform !== 'win32') {
    throw new Error('WSL skill discovery is only available on Windows.')
  }
  // Discovery runs from passive UI; the home probe and the in-distro scan would start a stopped distro.
  if (options.refuseStoppedWslDistro) {
    await assertWslUncPathRunning('', wslDistro)
  }
  // Why async: a synchronous probe blocks main and, on a booting distro, kills its first boot.
  const homeDir = await getWslHomeAsync(wslDistro)
  if (!homeDir) {
    throw new Error(`Could not resolve the WSL home directory for ${wslDistro}.`)
  }

  const requestedCwd = target?.cwd?.trim()
  const parsedCwd = requestedCwd ? parseWslPath(requestedCwd) : null
  if (parsedCwd && parsedCwd.distro.toLowerCase() !== wslDistro.toLowerCase()) {
    throw new Error(
      `The workspace belongs to WSL distribution ${parsedCwd.distro}, not ${wslDistro}.`
    )
  }
  const linuxHomeDir = toLinuxPath(homeDir)
  const cwd = parsedCwd?.linuxPath ?? (requestedCwd ? toLinuxPath(requestedCwd) : undefined)
  return {
    kind: 'wsl',
    distro: wslDistro,
    homeDir: linuxHomeDir,
    cwd,
    ...(target?.names ? { names: target.names } : {}),
    ...(target?.sourceKinds ? { sourceKinds: target.sourceKinds } : {})
  }
}

// Repo sets widen native discovery; digest paths to bound key size.
function repoDigest(repos: readonly Repo[]): string {
  return stablePathId(
    repos
      // Execution host changes which repos are locally scannable even when their paths match.
      .map((repo) => `${getRepoExecutionHostId(repo)}\0${repo.path}`)
      .sort((left, right) => left.localeCompare(right, 'en'))
      // NUL cannot occur in paths, preventing ambiguous joined repo lists.
      .join('\0')
  )
}

// Keys use exact paths — lowercasing would alias two roots that are distinct on Linux.
function scanKey(
  target: ResolvedSkillDiscoveryTarget,
  repos: readonly Repo[],
  providerRootOverrides: SkillProviderRootOverrides | undefined
): string {
  const providerRoots = Object.entries(providerRootOverrides ?? {}).sort(([left], [right]) =>
    left.localeCompare(right)
  )
  const names = target.names?.slice().sort() ?? null
  const sourceKinds = target.sourceKinds?.slice().sort() ?? null
  return target.kind === 'wsl'
    ? JSON.stringify([
        'wsl',
        target.distro,
        target.homeDir,
        target.cwd ?? null,
        providerRoots,
        skillScanSourceKinds(target.sourceKinds) ?? null
      ])
    : JSON.stringify([
        'native',
        target.cwd ?? null,
        target.linkedSkillsFolder ?? null,
        target.cwd ? null : repoDigest(repos),
        providerRoots,
        names,
        sourceKinds
      ])
}

export async function discoverSkillsOnTarget(
  target: ResolvedSkillDiscoveryTarget,
  registeredRepos: readonly Repo[],
  options: {
    refresh?: boolean
    providerRootOverrides?: SkillProviderRootOverrides
    /** A user act (Share) may read stopped distros' folders; see `StoppedWslRootsReadScope`. */
    readStoppedWslRootsFor?: StoppedWslRootsReadScope
  } = {}
): Promise<SkillDiscoveryResult> {
  // A moved project's skills are its WSL host's; don't read them over the share.
  const repos = withoutWslMovedRepos([...registeredRepos])
  const refresh = options.refresh === true
  const readFor = options.readStoppedWslRootsFor
  const gate = readFor ? { readStoppedWslRootsFor: readFor } : {}
  const userActKey =
    readFor === undefined ? '' : `:user-act:${stoppedWslRootsReadScopeKey(readFor)}`
  try {
    const outcome = await targetScans.run(
      // A gated and an ungated scan of one target must not answer for each other.
      `${scanKey(target, repos, options.providerRootOverrides)}${userActKey}`,
      { ttlMs: target.kind === 'wsl' ? WSL_RESULT_TTL_MS : 0, refresh },
      async (): Promise<TargetScanObservation> => {
        if (target.kind === 'wsl') {
          return {
            kind: 'wsl',
            observation: await discoverSkillObservationInWsl({
              distro: target.distro,
              homeDir: target.homeDir,
              ...(target.cwd ? { cwd: target.cwd } : {}),
              sourceKinds: skillScanSourceKinds(target.sourceKinds),
              providerRootOverrides: options.providerRootOverrides
            })
          }
        }
        const result = await (target.cwd
          ? discoverSkills({
              repos: [],
              cwd: target.cwd,
              ...(target.linkedSkillsFolder
                ? { linkedSkillsFolder: target.linkedSkillsFolder }
                : {}),
              refresh,
              ...(target.names ? { names: target.names } : {}),
              ...(target.sourceKinds ? { sourceKinds: target.sourceKinds } : {}),
              providerRootOverrides: options.providerRootOverrides,
              ...gate
            })
          : discoverSkills({
              repos: [...repos],
              refresh,
              ...(target.names ? { names: target.names } : {}),
              ...(target.sourceKinds ? { sourceKinds: target.sourceKinds } : {}),
              providerRootOverrides: options.providerRootOverrides,
              ...gate
            }))
        return { kind: 'native', result }
      }
    )
    if (
      process.platform === 'win32' &&
      target.kind === 'native-host' &&
      outcome.value.kind === 'native' &&
      !target.cwd &&
      !target.linkedSkillsFolder &&
      !target.names &&
      !target.sourceKinds &&
      !readFor
    ) {
      windowsCatalog = { repos: repoDigest(repos), skills: outcome.value.result.skills }
    }
    return outcome.value.kind === 'wsl'
      ? projectWslSkillDiscovery(outcome.value.observation, target.sourceKinds, target.names)
      : outcome.value.result
  } catch (error) {
    if (!isSkillRootUnavailableError(error)) {
      throw error
    }
    // A failed target scan has no partial answer; zero skills would falsely imply uninstall. Preserve retryable error.
    throw new Error('Skill discovery is still reading a slow location. Try again.', {
      cause: error
    })
  }
}
