import { homedir } from 'node:os'
import { posix as pathPosix } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import {
  POSIX_SKILL_PATH_SEMANTICS,
  nativeSkillPathSemantics,
  type SkillPathSemantics
} from '../../../shared/skills/paths/skill-path-containment'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { discoverAntigravityPluginSkillSources } from '../discovery/antigravity-plugin-skill-sources'
import {
  discoverClaudePluginSkillSources,
  resolveClaudeConfigDir
} from '../discovery/claude-plugin-skill-sources'
import { discoverClaudePluginSkillSourcesInWsl } from '../discovery/claude-plugin-skill-sources-wsl'
import {
  buildSkillDiscoverySources,
  type SkillScanRoot
} from '../discovery/skill-discovery-sources'
import { withHermesActiveProfile } from '../discovery/skill-relocated-home-roots'
import type { ResolvedSkillDiscoveryTarget } from '../discovery/skill-discovery-target'
import type { SkillProviderRootOverrides } from '../providers/skill-provider-destinations'
import {
  resolveEnvironmentSkillProviderRoots,
  withHermesSkillProviderRoot
} from '../providers/skill-provider-runtime-roots'

/** Rebuild roots from target, repos and provider overrides on the delete host; trusting client roots could authorize out-of-root deletion. */
export type SkillDeleteRootSet = {
  roots: SkillScanRoot[]
  semantics: SkillPathSemantics
  /** Translates a host-owned path into the spelling the filesystem accepts. */
  toFilesystemPath: (path: string) => string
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
    input.providerRootOverrides ??
    (await withHermesSkillProviderRoot(
      resolveEnvironmentSkillProviderRoots(process.env, home),
      home,
      { followActiveProfile: false }
    ))
  const [claudePluginRoots, antigravityPluginRoots] = await Promise.all([
    discoverClaudePluginSkillSources({
      claudeConfigDir: resolveClaudeConfigDir(home, providerRootOverrides.claude),
      cwd
    }).catch(() => []),
    discoverAntigravityPluginSkillSources({
      homeDir: home,
      ignoreChatRoute: true,
      maxPlugins: null
    }).catch(() => [])
  ])
  // Match discovery's cwd exclusivity and process.cwd fallback; clearing repos alone does not exclude other workspace roots.
  const sources = buildSkillDiscoverySources({
    homeDir: home,
    ...(cwd ? { cwd } : {}),
    repos: cwd ? [] : [...input.repos],
    providerRootOverrides
  })
  const discovered = await withHermesActiveProfile(sources)
  return {
    roots: [
      ...discovered,
      // The root Hermes home can still hold the skill or links to it while a profile is active.
      ...sources.filter((source, index) => source.path !== discovered[index].path),
      ...claudePluginRoots,
      ...antigravityPluginRoots
    ],
    semantics: nativeSkillPathSemantics(),
    toFilesystemPath: (path) => path
  }
}
