import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { checkCloneTarget } from './clone-target-check'
import { cloneUrlFromPaste, getSavedProjectPathKeys } from './repo-clone-path'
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
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('checks the repository folder for a GitLab README anchor', async () => {
  // Why: the #fragment used to become part of the folder name, so an existing clone was missed.
  const root = mkdtempSync(join(tmpdir(), 'orca-saved-clone-target-'))
  roots.push(root)
  const path = join(root, 'cli')
  mkdirSync(path)
  writeFileSync(join(path, 'README.md'), '# CLI\n')

  await expect(
    checkCloneTarget(
      { url: 'https://gitlab.com/gitlab-org/cli#installation', destination: root },
      () => undefined,
      LOCAL_EXECUTION_HOST_ID
    )
  ).resolves.toMatchObject({ status: 'taken', folderName: 'cli', reason: 'not-empty' })
})

it('reads a pasted clone command and a forge address without https, but never replaces a local folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-saved-clone-target-'))
  roots.push(root)
  mkdirSync(join(root, 'github.com/me/local'), { recursive: true })
  mkdirSync(join(root, 'github.com/me/bare.git'))
  const expected = {
    'git clone https://github.com/stablyai/orca.git': 'https://github.com/stablyai/orca.git',
    'git clone git@github.com:stablyai/orca.git': 'git@github.com:stablyai/orca.git',
    'github.com/stablyai/orca': 'https://github.com/stablyai/orca',
    'gitlab.com/group/sub/cli': 'https://gitlab.com/group/sub/cli',
    'github.com/me/local': 'github.com/me/local',
    'github.com/me/bare': 'github.com/me/bare',
    'git clone --depth 1 https://github.com/stablyai/orca':
      'git clone --depth 1 https://github.com/stablyai/orca',
    'github.com.example.org/stablyai/orca': 'github.com.example.org/stablyai/orca'
  }
  const read = await Promise.all(
    Object.keys(expected).map(async (pasted) => [pasted, await cloneUrlFromPaste(pasted, root)])
  )
  expect(Object.fromEntries(read)).toEqual(expected)
})

describe('reuseSavedCloneTarget', () => {
  it('reuses a finished clone of the same repo spelled differently', async () => {
    const project = saved(checkout('git@github.com:stablyai/orca.git'))
    await expect(decide(project, 'https://github.com/stablyai/orca')).resolves.toBe(project)
  })

  it('refuses an unborn clone without tracking metadata, as Git 2.25 leaves during fetch', async () => {
    const path = checkout(url, { finished: false })
    git(path, 'symbolic-ref', 'HEAD', 'refs/heads/master')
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

  it('refuses a finished clone of a different URL with the same folder name', async () => {
    const project = saved(checkout('https://github.com/me/orca.git'))
    await expect(decide(project)).rejects.toThrow('"orca" is already an Orca project')
  })

  it('refuses another HTTP port while the folder holds a clone, and keeps settings once it is deleted', async () => {
    const remoteUrl = 'https://git.example.com:8443/acme/orca.git'
    const otherPort = 'https://git.example.com:9443/acme/orca.git'
    const path = checkout(remoteUrl)
    const project = saved(path, {
      gitRemoteIdentity: {
        canonicalKey: 'git.example.com/acme/orca',
        remoteName: 'origin',
        remoteUrl
      }
    })
    const savedKeys = await getSavedProjectPathKeys(path)
    const check = (requested: string) =>
      checkCloneTarget(
        { url: requested, destination: dirname(path) },
        (keys) => (keys.some((key) => savedKeys.includes(key)) ? project : undefined),
        LOCAL_EXECUTION_HOST_ID
      )
    await expect(decide(project, remoteUrl)).resolves.toBe(project)
    await expect(decide(saved(path), otherPort)).rejects.toThrow('already an Orca project')
    await expect(check(remoteUrl)).resolves.toMatchObject({ status: 'free' })
    await expect(check(otherPort)).resolves.toMatchObject({
      status: 'taken',
      suggestedFolderName: 'orca-acme'
    })

    // The saved URL can be stale, so its port cannot refuse recreating a deleted folder.
    rmSync(path, { recursive: true })
    await expect(decide(project, otherPort)).resolves.toBeNull()
    await expect(check(otherPort)).resolves.toMatchObject({ status: 'free' })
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

  it('allows a missing SSH clone to be recreated at the default HTTPS endpoint only', async () => {
    const project = saved(join(tmpdir(), 'orca-saved-clone-target-absent'), {
      gitRemoteIdentity: {
        canonicalKey: 'ssh.github.com/stablyai/orca',
        remoteName: 'origin',
        remoteUrl: 'ssh://git@ssh.github.com:443/stablyai/orca.git'
      }
    })
    await expect(decide(project, url)).resolves.toBeNull()
    await expect(decide(project, 'https://github.com:8443/stablyai/orca.git')).rejects.toThrow(
      'recorded as a different repository'
    )
  })

  it('keeps missing IPv6 clone settings when the saved key predates bracketed host parsing', async () => {
    const project = saved(join(tmpdir(), 'orca-saved-clone-target-absent'), {
      gitRemoteIdentity: {
        canonicalKey: '[2001/db8::1]:team/repo',
        remoteName: 'origin',
        remoteUrl: 'git@[2001:db8::1]:team/repo.git'
      }
    })
    await expect(decide(project, 'ssh://git@[2001:db8::1]/team/repo.git')).resolves.toBeNull()
    await expect(decide(project, 'ssh://git@[2001:db8::2]/team/repo.git')).rejects.toThrow(
      'recorded as a different repository'
    )
    await expect(decide(project, 'ssh://git@[2001:db8::1]/other/repo.git')).rejects.toThrow(
      'recorded as a different repository'
    )
  })

  it('matches the bracketed SCP port form Git accepts with its ssh:// URL', async () => {
    const project = saved(join(tmpdir(), 'orca-saved-clone-target-absent'), {
      gitRemoteIdentity: {
        canonicalKey: '[git.example.com/2222]:team/repo',
        remoteName: 'origin',
        remoteUrl: 'git@[git.example.com:2222]:team/repo.git'
      }
    })
    await expect(
      decide(project, 'ssh://git@git.example.com:2222/team/repo.git')
    ).resolves.toBeNull()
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
