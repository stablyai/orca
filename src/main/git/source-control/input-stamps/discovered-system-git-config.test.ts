import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getDiscoveredSystemConfigFiles,
  recordDiscoveredSystemConfigFiles
} from './discovered-system-git-config'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('recordDiscoveredSystemConfigFiles', () => {
  it('does not record a repository include outside .git as system config', () => {
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '')
    vi.stubEnv('GIT_CONFIG_SYSTEM', '')
    const repo = path.resolve('/work/repo')
    const commonDir = path.join(repo, '.git')
    const systemConfig = path.resolve('/etc/gitconfig')
    const globalConfig = path.resolve('/home/user/.gitconfig')
    const globalInclude = path.resolve('/home/user/shared.gitconfig')
    const repoInclude = path.join(repo, '.gitconfig')

    // Git's read order: system, global (with its include), then the repository config and its include.
    recordDiscoveredSystemConfigFiles(
      [globalConfig, path.join(commonDir, 'config')],
      new Set([
        systemConfig,
        globalConfig,
        globalInclude,
        path.join(commonDir, 'config'),
        repoInclude
      ]),
      new Set(),
      { commonDir, gitDir: commonDir }
    )

    const discovered = getDiscoveredSystemConfigFiles()
    expect(discovered).toContain(systemConfig)
    expect(discovered).toContain(globalInclude)
    expect(discovered).not.toContain(repoInclude)
  })
})
