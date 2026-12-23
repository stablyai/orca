import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectMember } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildLinkedMemberPathKeys,
  filterNewDiscoveredRepos,
  findMatchingRepoByPath,
  isMemberPathLinked
} from './project-member-path-matching'

function makeRepo(id: string, path: string, connectionId?: string): Repo {
  return {
    id,
    path,
    displayName: id,
    badgeColor: '#000000',
    addedAt: 0,
    ...(connectionId ? { connectionId } : {})
  }
}

describe('project member path matching (#78273)', () => {
  it('matches Windows paths across separator, drive/path casing, and trailing slashes', () => {
    const existingMember: ProjectMember = {
      id: 'm1',
      displayName: 'app-a',
      kind: 'git',
      sourcePath: 'D:/work/app-a',
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }
    const repoA = makeRepo('repo-a', 'D:/work/app-a')
    const keys = buildLinkedMemberPathKeys(
      [existingMember],
      [repoA],
      LOCAL_EXECUTION_HOST_ID,
      'win32'
    )

    expect(isMemberPathLinked(keys, 'D:\\work\\app-a', 'win32')).toBe(true)
    expect(isMemberPathLinked(keys, 'd:\\Work\\App-A\\', 'win32')).toBe(true)
    expect(
      findMatchingRepoByPath([repoA], LOCAL_EXECUTION_HOST_ID, 'd:\\Work\\App-A\\', 'win32')
    ).toBe(repoA)
    expect(
      filterNewDiscoveredRepos(
        [{ path: 'D:\\work\\app-a' }, { path: 'D:/work/app-c' }, { path: 'D:\\work\\app-c\\' }],
        keys,
        'win32'
      )
    ).toEqual([{ path: 'D:/work/app-c' }])
  })

  it('preserves POSIX case sensitivity and literal backslashes', () => {
    const member: ProjectMember = {
      id: 'm1',
      displayName: 'App-A',
      kind: 'git',
      sourcePath: '/work/App-A',
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }
    const backslashMember: ProjectMember = {
      id: 'm2',
      displayName: 'team',
      kind: 'git',
      sourcePath: '/srv/team\\repo',
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }
    const keys = buildLinkedMemberPathKeys(
      [member, backslashMember],
      [],
      LOCAL_EXECUTION_HOST_ID,
      'linux'
    )

    expect(isMemberPathLinked(keys, '/work/App-A/', 'linux')).toBe(true)
    expect(isMemberPathLinked(keys, '/work/app-a', 'linux')).toBe(false)
    expect(isMemberPathLinked(keys, '/srv/team/repo', 'linux')).toBe(false)
    expect(isMemberPathLinked(keys, '/srv/team\\repo', 'linux')).toBe(true)
  })

  it('preserves distinct NFC and NFD paths on Linux while folding them on macOS', () => {
    const nfc = '/work/caf\u00e9'
    const nfd = '/work/cafe\u0301'
    const nfcRepo = makeRepo('repo-nfc', nfc)
    const member: ProjectMember = {
      id: 'm-nfc',
      displayName: 'cafe',
      kind: 'git',
      repoId: nfcRepo.id,
      sourcePath: nfc,
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }

    const linuxKeys = buildLinkedMemberPathKeys(
      [member],
      [nfcRepo],
      LOCAL_EXECUTION_HOST_ID,
      'linux'
    )
    expect(isMemberPathLinked(linuxKeys, nfc, 'linux')).toBe(true)
    expect(isMemberPathLinked(linuxKeys, nfd, 'linux')).toBe(false)
    expect(findMatchingRepoByPath([nfcRepo], LOCAL_EXECUTION_HOST_ID, nfd, 'linux')).toBeUndefined()
    expect(filterNewDiscoveredRepos([{ path: nfc }, { path: nfd }], linuxKeys, 'linux')).toEqual([
      { path: nfd }
    ])

    const macKeys = buildLinkedMemberPathKeys(
      [member],
      [nfcRepo],
      LOCAL_EXECUTION_HOST_ID,
      'darwin'
    )
    expect(isMemberPathLinked(macKeys, nfd, 'darwin')).toBe(true)
    expect(findMatchingRepoByPath([nfcRepo], LOCAL_EXECUTION_HOST_ID, nfd, 'darwin')).toBe(nfcRepo)
    expect(filterNewDiscoveredRepos([{ path: nfd }], macKeys, 'darwin')).toEqual([])
  })

  it('folds WSL UNC aliases without lowercasing the Linux tail (no double normalization)', () => {
    const wslMember: ProjectMember = {
      id: 'm1',
      displayName: 'app-a',
      kind: 'git',
      sourcePath: '\\\\wsl.localhost\\Ubuntu\\home\\Alice\\app-a',
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }
    const keys = buildLinkedMemberPathKeys([wslMember], [], LOCAL_EXECUTION_HOST_ID, 'win32')

    expect(isMemberPathLinked(keys, '//wsl$/ubuntu/home/Alice/app-a', 'win32')).toBe(true)
    expect(isMemberPathLinked(keys, '//wsl$/ubuntu/home/alice/app-a', 'win32')).toBe(false)
  })

  it('resolves repoId-only members and isolates same-ID repo twins by execution host', () => {
    const localTwin = makeRepo('shared-id', 'D:/work/app-a')
    const remoteTwin = makeRepo('shared-id', '/srv/app-a', 'ssh-1')
    const repos = [localTwin, remoteTwin]
    const members: ProjectMember[] = [
      {
        id: 'm-local',
        displayName: 'local',
        kind: 'git',
        repoId: localTwin.id,
        sourcePath: 'D:\\work\\app-a'
      }
    ]

    const localKeys = buildLinkedMemberPathKeys(members, repos, LOCAL_EXECUTION_HOST_ID, 'win32')
    expect(isMemberPathLinked(localKeys, 'D:\\work\\app-a', 'win32')).toBe(true)
    expect(isMemberPathLinked(localKeys, '/srv/app-a', 'linux')).toBe(false)

    const remoteHostId = toSshExecutionHostId('ssh-1')
    const remoteKeys = buildLinkedMemberPathKeys(members, repos, remoteHostId, 'linux')
    expect(isMemberPathLinked(remoteKeys, '/srv/app-a', 'linux')).toBe(true)
    expect(isMemberPathLinked(remoteKeys, 'D:\\work\\app-a', 'win32')).toBe(false)

    expect(findMatchingRepoByPath(repos, remoteHostId, '/srv/app-a', 'linux')).toBe(remoteTwin)
    expect(
      findMatchingRepoByPath(repos, LOCAL_EXECUTION_HOST_ID, '/srv/app-a', 'linux')
    ).toBeUndefined()
  })
})
