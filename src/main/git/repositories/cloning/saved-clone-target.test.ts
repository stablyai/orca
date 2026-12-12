import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { reuseSavedCloneTarget } from './saved-clone-target'

const url = 'https://github.com/stablyai/orca.git'
const roots: string[] = []

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args])
}

// finished=false models interrupted checkout; commits=false models a finished empty clone.
function checkout(originUrl: string, { finished = true, commits = true } = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'orca-saved-clone-target-'))
  roots.push(root)
  const path = join(root, 'orca')
  if (finished && !commits) {
    const source = join(root, 'empty-source')
    execFileSync('git', ['init', '-q', source])
    execFileSync('git', ['clone', '-q', source, path], { stdio: 'ignore' })
    git(path, 'remote', 'set-url', 'origin', originUrl)
  } else {
    execFileSync('git', ['init', '-q', path])
    git(path, 'remote', 'add', 'origin', originUrl)
  }
  if (!finished) {
    writeFileSync(join(path, '.git', 'HEAD'), 'ref: refs/heads/.invalid\n')
  } else if (commits) {
    git(path, 'commit', '-q', '--allow-empty', '-m', 'init')
  }
  return path
}

function saved(path: string, extra: Partial<Repo> = {}): Repo {
  return {
    id: 'saved',
    path,
    displayName: 'orca',
    badgeColor: '#fff',
    addedAt: 1,
    kind: 'git',
    ...extra
  }
}

const decide = (project: Repo, requested = url) =>
  reuseSavedCloneTarget(() => project, requested, LOCAL_EXECUTION_HOST_ID)

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('reuseSavedCloneTarget', () => {
  it('reuses a finished clone of the same repo spelled differently', async () => {
    const project = saved(checkout('git@github.com:stablyai/orca.git'))
    await expect(decide(project, 'https://github.com/stablyai/orca')).resolves.toBe(project)
  })

  it('reuses a finished clone of an empty repository, whose HEAD is unborn', async () => {
    const project = saved(checkout(url, { commits: false }))
    await expect(decide(project)).resolves.toBe(project)
  })

  it('refuses an unborn clone without tracking metadata, as Git 2.25 leaves during fetch', async () => {
    const path = checkout(url, { finished: false })
    git(path, 'symbolic-ref', 'HEAD', 'refs/heads/master')
    await expect(decide(saved(path))).rejects.toThrow('already an Orca project')
  })

  it('matches the exact unborn branch when its name contains regex metacharacters', async () => {
    const path = checkout(url, { commits: false })
    const branch = 'release/v1.2+probe'
    git(path, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`)
    git(path, 'config', `branch.${branch}.remote`, 'origin')
    git(path, 'config', `branch.${branch}.merge`, `refs/heads/${branch}`)
    await expect(decide(saved(path))).resolves.toMatchObject({ path })
    git(path, 'config', '--unset', `branch.${branch}.remote`)
    git(path, 'config', 'branch.release/v1x222probe.remote', 'origin')
    await expect(decide(saved(path))).rejects.toThrow('already an Orca project')
  })

  it('refuses an empty clone with duplicate origin URLs or incomplete tracking metadata', async () => {
    const path = checkout(url, { commits: false })
    git(path, 'remote', 'set-url', '--add', 'origin', url)
    await expect(decide(saved(path))).rejects.toThrow('already an Orca project')
    git(path, 'config', '--replace-all', 'remote.origin.url', url)
    const head = execFileSync('git', ['-C', path, 'symbolic-ref', '--short', 'HEAD'], {
      encoding: 'utf8'
    }).trim()
    git(path, 'config', '--unset', `branch.${head}.merge`)
    await expect(decide(saved(path))).rejects.toThrow('already an Orca project')
  })

  it('reuses a finished clone left on a detached HEAD', async () => {
    const path = checkout(url)
    git(path, 'update-ref', '--no-deref', 'HEAD', 'HEAD')
    const project = saved(path)
    await expect(decide(project)).resolves.toBe(project)
  })

  it('does not reuse a folder nested inside a clone of an empty repository', async () => {
    const nested = join(checkout(url, { commits: false }), 'orca')
    mkdirSync(nested)
    await expect(decide(saved(nested))).rejects.toThrow('already an Orca project')
  })

  it('refuses a finished clone of a different URL with the same folder name', async () => {
    const project = saved(checkout('https://github.com/me/orca.git'))
    await expect(decide(project)).rejects.toThrow('"orca" is already an Orca project')
  })

  it('says the recorded repository differs without disclosing its credential-bearing URL', async () => {
    const project = saved(join(tmpdir(), 'orca-saved-clone-target-absent'), {
      gitRemoteIdentity: {
        canonicalKey: 'github.com/someone/orca',
        remoteName: 'origin',
        remoteUrl: 'https://synthetic-user:synthetic-secret@github.com/someone/orca.git'
      }
    })
    const result = decide(project)
    await expect(result).rejects.toThrow('recorded as a different repository')
    await expect(result).rejects.not.toThrow('synthetic-secret')
    await expect(result).rejects.not.toThrow(project.gitRemoteIdentity?.remoteUrl ?? '')
  })

  it('refuses a finished clone of a different local path, which does not normalize', async () => {
    const project = saved(checkout('/srv/other/orca'))
    await expect(decide(project, '/srv/mine/orca')).rejects.toThrow('already an Orca project')
  })

  it('does not reuse a clone that was killed before it finished', async () => {
    const identity = {
      canonicalKey: 'github.com/stablyai/orca',
      remoteName: 'origin',
      remoteUrl: url
    }
    const path = checkout(url, { finished: false })
    await expect(decide(saved(path))).rejects.toThrow('already an Orca project')
    await expect(decide(saved(path, { gitRemoteIdentity: identity }))).resolves.toBeNull()
  })

  it('does not reuse a clone whose origin also lists another URL', async () => {
    const path = checkout('https://github.com/me/orca.git')
    git(path, 'remote', 'set-url', '--add', 'origin', url)
    await expect(decide(saved(path))).rejects.toThrow('already an Orca project')
  })

  it('recreates a missing Azure folder stored under the previous SSH key', async () => {
    const requested = 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo'
    const project = saved(join(tmpdir(), 'orca-saved-clone-target-azure-absent'), {
      gitRemoteIdentity: {
        canonicalKey: 'ssh.dev.azure.com/v3/myorg/Proj/Repo',
        remoteName: 'origin',
        remoteUrl: requested
      }
    })
    await expect(decide(project, requested)).resolves.toBeNull()
    await expect(
      decide(
        saved(join(tmpdir(), 'orca-saved-clone-target-vs-absent'), {
          gitRemoteIdentity: {
            canonicalKey: 'vs-ssh.visualstudio.com/v3/myorg/Proj/Repo',
            remoteName: 'origin',
            remoteUrl: 'git@vs-ssh.visualstudio.com:v3/myorg/Proj/Repo'
          }
        }),
        'git@vs-ssh.visualstudio.com:v3/myorg/Proj/Repo'
      )
    ).resolves.toBeNull()
    await expect(
      decide(
        saved(join(tmpdir(), 'orca-saved-clone-target-azure-space'), {
          gitRemoteIdentity: {
            canonicalKey: 'ssh.dev.azure.com/v3/myorg/Team Project/Repo',
            remoteName: 'origin',
            remoteUrl: 'git@ssh.dev.azure.com:v3/myorg/Team Project/Repo'
          }
        }),
        'git@ssh.dev.azure.com:v3/myorg/Team Project/Repo'
      )
    ).resolves.toBeNull()
  })

  it('still refuses a missing Azure folder recorded as another repository', async () => {
    const project = saved(join(tmpdir(), 'orca-saved-clone-target-azure-other'), {
      gitRemoteIdentity: {
        canonicalKey: 'ssh.dev.azure.com/v3/myorg/Proj/Other',
        remoteName: 'origin',
        remoteUrl: 'git@ssh.dev.azure.com:v3/myorg/Proj/Other'
      }
    })
    await expect(decide(project, 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo')).rejects.toThrow(
      'different repository'
    )
    const namedGit = saved(join(tmpdir(), 'orca-saved-clone-target-azure-repo-git'), {
      gitRemoteIdentity: {
        canonicalKey: 'ssh.dev.azure.com/v3/myorg/Proj/Repo',
        remoteName: 'origin',
        remoteUrl: 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo'
      }
    })
    await expect(
      decide(namedGit, 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo.git.git')
    ).rejects.toThrow('different repository')
  })

  it('recreates a missing folder whose repository name itself ends in .git', async () => {
    const requested = 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo.git.git'
    const project = saved(join(tmpdir(), 'orca-saved-clone-target-azure-git-name'), {
      gitRemoteIdentity: {
        canonicalKey: 'ssh.dev.azure.com/v3/myorg/Proj/Repo.git',
        remoteName: 'origin',
        remoteUrl: requested
      }
    })
    await expect(decide(project, requested)).resolves.toBeNull()
  })

  it('uses the stored Azure URL when an earlier key stripped the repository name', async () => {
    const project = saved(join(tmpdir(), 'orca-saved-clone-target-azure-stripped'), {
      gitRemoteIdentity: {
        canonicalKey: 'dev.azure.com/myorg/Proj/_git/Repo',
        remoteName: 'origin',
        remoteUrl: 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo.git.git'
      }
    })
    await expect(decide(project, 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo')).rejects.toThrow(
      'different repository'
    )
    await expect(
      decide(project, 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo.git.git')
    ).resolves.toBeNull()
  })

  it('does not treat an https URL on the Azure SSH host as the saved project', async () => {
    const httpsProject = saved(join(tmpdir(), 'orca-saved-clone-target-azure-https-host'), {
      gitRemoteIdentity: {
        canonicalKey: 'dev.azure.com/myorg/Proj/_git/Repo',
        remoteName: 'origin',
        remoteUrl: 'https://dev.azure.com/myorg/Proj/_git/Repo'
      }
    })
    await expect(
      decide(httpsProject, 'https://ssh.dev.azure.com/v3/myorg/Proj/Repo')
    ).rejects.toThrow('different repository')
    const normalizedSshHost = saved(join(tmpdir(), 'orca-saved-clone-target-azure-ssh-host-url'), {
      gitRemoteIdentity: {
        canonicalKey: 'ssh.dev.azure.com/v3/myorg/Proj/Repo',
        remoteName: 'origin',
        remoteUrl: 'https://ssh.dev.azure.com/v3/myorg/Proj/Repo'
      }
    })
    await expect(
      decide(normalizedSshHost, 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo')
    ).rejects.toThrow('different repository')
    const legacyKey = saved(join(tmpdir(), 'orca-saved-clone-target-azure-legacy-key'), {
      gitRemoteIdentity: {
        canonicalKey: 'ssh.dev.azure.com/v3/myorg/Proj/Repo',
        remoteName: 'origin',
        remoteUrl: 'ssh.dev.azure.com/v3/myorg/Proj/Repo'
      }
    })
    await expect(decide(legacyKey, 'git@ssh.dev.azure.com:v3/myorg/Proj/Repo')).resolves.toBeNull()
  })

  it('refuses to re-clone into a fork project whose stored identity is its upstream', async () => {
    const path = join(tmpdir(), 'orca-saved-clone-target-deleted-fork')
    const upstream = {
      canonicalKey: 'github.com/stablyai/orca',
      remoteName: 'upstream',
      remoteUrl: url
    }
    await expect(decide(saved(path, { gitRemoteIdentity: upstream }))).rejects.toThrow(
      'already an Orca project'
    )
  })

  it('does not reuse a folder that only sits inside a clone of the URL', async () => {
    const nested = join(checkout(url), 'orca')
    mkdirSync(nested)
    await expect(decide(saved(nested))).rejects.toThrow('already an Orca project')
  })
})
