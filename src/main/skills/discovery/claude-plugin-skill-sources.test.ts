import { posix as pathPosix } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  resolveClaudePluginSkillInstalls,
  type ClaudePluginMetadata
} from './claude-plugin-skill-sources'

function pluginMetadata(
  pluginId: string,
  installs: Record<string, unknown>[],
  settings: Record<string, unknown>[] = [{ enabledPlugins: { [pluginId]: true } }]
): ClaudePluginMetadata {
  return {
    installedPlugins: JSON.stringify({ plugins: { [pluginId]: installs } }),
    settings: settings.map((entry) => JSON.stringify(entry))
  }
}

describe('resolveClaudePluginSkillInstalls', () => {
  it('prefers main-repo project and local installs over user install in a linked worktree', () => {
    const projectMetadata = pluginMetadata('reviewer@marketplace', [
      { scope: 'user', installPath: '/cache/reviewer/user-v1' },
      { scope: 'project', projectPath: '/repos/app', installPath: '/cache/reviewer/project-v2' }
    ])
    const projectInstalls = resolveClaudePluginSkillInstalls({
      metadata: projectMetadata,
      cwd: '/worktrees/app-feature',
      mainRepoPath: '/repos/app',
      pathApi: pathPosix
    })
    expect(projectInstalls.map((entry) => entry.installPath)).toEqual([
      '/cache/reviewer/project-v2'
    ])

    const localMetadata = pluginMetadata('reviewer@marketplace', [
      { scope: 'user', installPath: '/cache/reviewer/user-v1' },
      { scope: 'local', projectPath: '/repos/app', installPath: '/cache/reviewer/local-v3' }
    ])
    const localInstalls = resolveClaudePluginSkillInstalls({
      metadata: localMetadata,
      cwd: '/worktrees/app-feature',
      mainRepoPath: '/repos/app',
      pathApi: pathPosix
    })
    expect(localInstalls.map((entry) => entry.installPath)).toEqual(['/cache/reviewer/local-v3'])
  })

  it('prefers a main-repo local install over a worktree project install', () => {
    const metadata = pluginMetadata('reviewer@marketplace', [
      {
        scope: 'project',
        projectPath: '/worktrees/app-feature',
        installPath: '/cache/reviewer/worktree-project'
      },
      {
        scope: 'local',
        projectPath: '/repos/app',
        installPath: '/cache/reviewer/main-local'
      }
    ])
    const installs = resolveClaudePluginSkillInstalls({
      metadata,
      cwd: '/worktrees/app-feature',
      mainRepoPath: '/repos/app',
      pathApi: pathPosix
    })
    expect(installs.map((entry) => entry.installPath)).toEqual(['/cache/reviewer/main-local'])
  })

  it('keeps a worktree install over a main-repo install of the same scope', () => {
    const metadata = pluginMetadata('reviewer@marketplace', [
      {
        scope: 'project',
        projectPath: '/wt',
        installPath: '/cache/reviewer/worktree-project'
      },
      {
        scope: 'project',
        projectPath: '/Users/alice/projects/my-app',
        installPath: '/cache/reviewer/main-project'
      }
    ])
    const installs = resolveClaudePluginSkillInstalls({
      metadata,
      cwd: '/wt',
      mainRepoPath: '/Users/alice/projects/my-app',
      pathApi: pathPosix
    })
    expect(installs.map((entry) => entry.installPath)).toEqual(['/cache/reviewer/worktree-project'])
  })

  it('does not inherit an install anchored above the main repo over a user install', () => {
    const metadata = pluginMetadata('reviewer@marketplace', [
      { scope: 'user', installPath: '/cache/reviewer/user-v1' },
      { scope: 'project', projectPath: '/repos', installPath: '/cache/reviewer/parent-project' }
    ])
    const installs = resolveClaudePluginSkillInstalls({
      metadata,
      cwd: '/worktrees/app-feature',
      mainRepoPath: '/repos/app',
      pathApi: pathPosix
    })
    expect(installs.map((entry) => entry.installPath)).toEqual(['/cache/reviewer/user-v1'])
  })
})
