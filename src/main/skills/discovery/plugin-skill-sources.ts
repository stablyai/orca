import { discoverAntigravityPluginSkillSources } from './antigravity-plugin-skill-sources'
import {
  applyClaudePluginManifestNames,
  discoverClaudePluginSkillInstalls
} from './claude-plugin-skill-sources'
import type { SkillScanRoot } from './skill-discovery-sources'

/** Skill roots of the plugins Claude and Antigravity load for a home or workspace. */
export async function discoverPluginSkillSources(args: {
  homeDir: string
  /** Null holds Claude plugins back, e.g. while their config dir sits on a stopped WSL distro. */
  claudeConfigDir: string | null
  cwd?: string
  signal?: AbortSignal
}): Promise<SkillScanRoot[]> {
  const { homeDir, claudeConfigDir, cwd, signal } = args
  const [claude, antigravity] = await Promise.all([
    claudeConfigDir === null
      ? []
      : discoverClaudePluginSkillInstalls({ claudeConfigDir, cwd, signal }).then((installs) =>
          applyClaudePluginManifestNames(installs, signal)
        ),
    discoverAntigravityPluginSkillSources({ homeDir, signal })
  ])
  return [...claude, ...antigravity]
}
