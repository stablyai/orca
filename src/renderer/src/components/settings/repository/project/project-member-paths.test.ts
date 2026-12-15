import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { ProjectMember } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildLinkedMemberPathKeys,
  linkedMemberPathKey,
  resolveProjectNestedScanPath
} from './project-member-paths'

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo {
  return {
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 1,
    kind: 'git',
    ...overrides
  }
}

describe('project-member-paths', () => {
  const remoteHostId = toRuntimeExecutionHostId('env-1')

  it('isolates linked member path keys across execution hosts while deduplicating same-host alternate spellings', () => {
    const remoteRepo = makeRepo({
      id: 'repo-remote',
      path: 'C:\\Projects\\Tools\\',
      executionHostId: remoteHostId
    })
    const localRepo = makeRepo({
      id: 'repo-local',
      path: '/workspace/main'
    })
    const members: ProjectMember[] = [
      {
        id: 'member-remote',
        displayName: 'Tools',
        kind: 'git',
        repoId: remoteRepo.id,
        sourcePath: 'C:\\Projects\\Tools',
        sourceHostId: remoteHostId
      },
      {
        id: 'member-remote-disk',
        displayName: 'RemoteDisk',
        kind: 'git',
        sourcePath: '/workspace/shared-path',
        sourceHostId: remoteHostId
      },
      {
        id: 'member-local-anchor',
        displayName: 'Main',
        kind: 'git',
        repoId: localRepo.id,
        sourcePath: '/workspace/feature/',
        sourceHostId: LOCAL_EXECUTION_HOST_ID
      },
      {
        id: 'member-local-disk',
        displayName: 'LocalDisk',
        kind: 'git',
        sourcePath: '/workspace/tools/'
      }
    ]
    const repoById = new Map([
      [remoteRepo.id, remoteRepo],
      [localRepo.id, localRepo]
    ])

    const keys = buildLinkedMemberPathKeys(members, repoById)

    // Cross-host isolation: runtime:* paths never collide with local candidates.
    expect(keys.has(linkedMemberPathKey(remoteHostId, 'c:/projects/tools'))).toBe(true)
    expect(keys.has(linkedMemberPathKey(LOCAL_EXECUTION_HOST_ID, 'c:/projects/tools'))).toBe(false)
    expect(keys.has(linkedMemberPathKey(remoteHostId, '/workspace/shared-path'))).toBe(true)
    expect(keys.has(linkedMemberPathKey(LOCAL_EXECUTION_HOST_ID, '/workspace/shared-path'))).toBe(
      false
    )

    // Same-host deduplication covers both canonical repo.path and checkout sourcePath spellings.
    expect(keys.has(linkedMemberPathKey(LOCAL_EXECUTION_HOST_ID, '/workspace/main/'))).toBe(true)
    expect(keys.has(linkedMemberPathKey(LOCAL_EXECUTION_HOST_ID, '/workspace/feature'))).toBe(true)
    expect(keys.has(linkedMemberPathKey(LOCAL_EXECUTION_HOST_ID, '/workspace/tools'))).toBe(true)
  })

  it('does not assign a member with an unknown repoId and missing sourceHostId to local', () => {
    const members: ProjectMember[] = [
      {
        id: 'member-unknown-no-host',
        displayName: 'Unknown',
        kind: 'git',
        repoId: 'repo-not-loaded',
        sourcePath: '/workspace/api'
      },
      {
        id: 'member-unknown-with-host',
        displayName: 'RemoteUnknown',
        kind: 'git',
        repoId: 'repo-remote-not-loaded',
        sourcePath: '/workspace/web',
        sourceHostId: remoteHostId
      }
    ]

    const keys = buildLinkedMemberPathKeys(members, new Map())

    expect(keys.has(linkedMemberPathKey(LOCAL_EXECUTION_HOST_ID, '/workspace/api'))).toBe(false)
    expect(keys.has(linkedMemberPathKey(remoteHostId, '/workspace/web'))).toBe(true)
    expect(keys.has(linkedMemberPathKey(LOCAL_EXECUTION_HOST_ID, '/workspace/web'))).toBe(false)
  })

  it('resolves the anchor checkout sourcePath for rescans only when its host matches', () => {
    const anchorRepo = makeRepo({
      id: 'repo-anchor',
      path: '/workspace/main'
    })

    expect(
      resolveProjectNestedScanPath(
        anchorRepo,
        [
          {
            id: 'member-anchor',
            displayName: 'Main',
            kind: 'git',
            repoId: anchorRepo.id,
            sourcePath: '/workspace/feature',
            sourceHostId: LOCAL_EXECUTION_HOST_ID
          }
        ],
        LOCAL_EXECUTION_HOST_ID
      )
    ).toBe('/workspace/feature')

    expect(
      resolveProjectNestedScanPath(
        anchorRepo,
        [
          {
            id: 'member-anchor',
            displayName: 'Main',
            kind: 'git',
            repoId: anchorRepo.id,
            sourcePath: '/remote/feature',
            sourceHostId: remoteHostId
          }
        ],
        LOCAL_EXECUTION_HOST_ID
      )
    ).toBe('/workspace/main')

    expect(resolveProjectNestedScanPath(anchorRepo, [], LOCAL_EXECUTION_HOST_ID)).toBe(
      '/workspace/main'
    )
  })
})
