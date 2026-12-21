import { homedir } from 'node:os'
import { posix as pathPosix } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../shared/execution-host/execution-host'
import {
  POSIX_SKILL_PATH_SEMANTICS,
  nativeSkillPathSemantics,
  type SkillPathSemantics
} from '../../../shared/skills/paths/skill-path-containment'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import {
  discoverClaudePluginSkillSources,
  resolveClaudeConfigDir
} from '../discovery/claude-plugin-skill-sources'
import { discoverClaudePluginSkillSourcesInWsl } from '../discovery/claude-plugin-skill-sources-wsl'
import { discoverPiPackageSkillSources } from '../discovery/pi-package-skill-sources'
import { isOnStoppedWslDistro } from '../discovery/skill-discovery-stopped-wsl-roots'
import {
  buildSkillDiscoverySources,
  type SkillScanRoot
} from '../discovery/skill-discovery-sources'
import type { ResolvedSkillDiscoveryTarget } from '../discovery/skill-discovery-target'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import { resolveEnvironmentSkillProviderRoots } from '../providers/skill-provider-runtime-roots'

/** Rebuild roots from target, repos and provider overrides on the delete host; trusting client roots could authorize out-of-root deletion. */
export type SkillDeleteRootSet = {
  roots: SkillScanRoot[]
  semantics: SkillPathSemantics
  /** Translates a host-owned path into the spelling the filesystem accepts. */
  toFilesystemPath: (path: string) => string
  /** Package roots whose skills could not be enumerated; deleting inside them cannot be proven safe. */
  unverifiedPackageRoots?: string[]
  /** Discovery failed outright, so no skill may be proven free of package ownership. */
  packageProtectionFailed?: boolean
}

// Any registered repo's local package may own a home skill, so ownership reads every repo's project
// settings; the result only blocks deletes, so it never widens the ordinary roots scoped to cwd.
async function discoverDeletePiPackageRoots(
  home: string,
  cwd: string | undefined,
  repos: readonly Repo[]
): Promise<{ roots: SkillScanRoot[]; unverified: string[]; failed: boolean }> {
  const otherCwds = [
    ...(cwd ? [] : [process.cwd()]),
    ...repos
      .filter((repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
      .map((repo) => repo.path)
  ].filter((path) => path !== cwd)
  // Reading a stopped distro's settings would start it; its packages may still own home skills.
  const stopped = await Promise.all(otherCwds.map((path) => isOnStoppedWslDistro(path)))
  const readableCwds = otherCwds.filter((_, index) => !stopped[index])
  const scopes = [
    cwd ? { cwd } : {},
    ...readableCwds.map((path) => ({ cwd: path, skipUserSettings: true }))
  ]
  const unavailable: SkillScanRoot[] = []
  let failed = false
  const groups = await Promise.all(
    scopes.map((scope) =>
      discoverPiPackageSkillSources({
        homeDir: home,
        forDeleteProtection: true,
        unavailableOut: unavailable,
        ...scope
      }).catch(() => {
        failed = true
        return []
      })
    )
  )
  return {
    roots: [...new Map(groups.flat().map((root) => [root.path, root])).values()],
    unverified: [
      ...unavailable.map((root) => root.path),
      // The repo path itself stays out: inspecting it would start the distro, and cwd scopes its skills out.
      ...(stopped.includes(true) ? [home] : [])
    ],
    failed
  }
}

export async function buildSkillDeleteRootSet(input: {
  target: ResolvedSkillDiscoveryTarget
  repos: readonly Repo[]
  providerRootOverrides?: SkillProviderRootOverrides
  homeDir?: string
}): Promise<SkillDeleteRootSet> {
  if (input.target.kind === 'wsl') {
    const { distro, homeDir } = input.target
    const cwd = input.target.cwd ?? homeDir
    return {
      roots: [
        ...buildSkillDiscoverySources({
          homeDir,
          cwd,
          repos: [],
          pathApi: pathPosix,
          providerRootOverrides: input.providerRootOverrides
        }),
        // Plugin metadata only enriches roots; read failure must not mark every skill unowned.
        ...(await discoverClaudePluginSkillSourcesInWsl({
          distro,
          homeDir,
          cwd,
          providerRootOverrides: input.providerRootOverrides
        }).catch(() => []))
      ],
      // A WSL runtime is POSIX and case-sensitive even though the process is win32.
      semantics: POSIX_SKILL_PATH_SEMANTICS,
      toFilesystemPath: (path) => toWindowsWslPath(path, distro)
    }
  }

  const home = input.homeDir ?? homedir()
  const cwd = input.target.cwd
  const providerRootOverrides =
    input.providerRootOverrides ?? resolveEnvironmentSkillProviderRoots()
  const [claudePluginRoots, piPackages] = await Promise.all([
    discoverClaudePluginSkillSources({
      claudeConfigDir: resolveClaudeConfigDir(home, providerRootOverrides.claude),
      cwd
    }).catch(() => []),
    discoverDeletePiPackageRoots(home, cwd, input.repos)
  ])
  return {
    roots: [
      // Match discovery's cwd exclusivity and process.cwd fallback; clearing repos alone does not exclude other workspace roots.
      ...buildSkillDiscoverySources({
        homeDir: home,
        ...(cwd ? { cwd } : {}),
        repos: cwd ? [] : [...input.repos],
        providerRootOverrides
      }),
      ...claudePluginRoots,
      ...piPackages.roots
    ],
    semantics: nativeSkillPathSemantics(),
    toFilesystemPath: (path) => path,
    unverifiedPackageRoots: piPackages.unverified,
    packageProtectionFailed: piPackages.failed
  }
}
