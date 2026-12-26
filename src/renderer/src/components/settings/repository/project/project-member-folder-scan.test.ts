import { describe, expect, it } from 'vitest'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import type { ProjectMember } from '../../../../../../shared/project/project-types'
import { PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildScannedProjectMembers,
  collectHostLinkedMemberPaths,
  formatScanCandidateRelativePath,
  prepareFolderScanCandidates,
  resolveRemoteFolderScanAvailabilityFromStatus,
  type RemoteFolderScanStatusEntry
} from './project-member-folder-scan'

function makeScan(repos: NestedRepoScanResult['repos']): NestedRepoScanResult {
  return {
    selectedPath: '/home/dev/work',
    selectedPathKind: 'non_git_folder',
    repos,
    truncated: false,
    timedOut: false,
    stopped: false,
    durationMs: 12,
    maxDepth: 3,
    maxRepos: 100,
    timeoutMs: 15_000
  }
}

describe('project-member-folder-scan', () => {
  it('skips already linked paths across trailing-slash normalization and leaves linked worktrees and unverified metadata unchecked by default', () => {
    const scan = makeScan([
      {
        path: '/home/dev/work/worktrees/api-wt',
        displayName: 'api-wt',
        depth: 2,
        isLinkedWorktree: true
      },
      { path: '/home/dev/work/api', displayName: 'api', depth: 1 },
      { path: '/home/dev/work/web', displayName: 'web', depth: 1 },
      {
        path: '/home/dev/work/broken-pointer',
        displayName: 'broken-pointer',
        depth: 1,
        gitMetadataUnknown: true
      }
    ])

    const prepared = prepareFolderScanCandidates({
      scan,
      linkedPaths: new Set(['/home/dev/work/api/'])
    })

    expect(prepared.alreadyLinkedCount).toBe(1)
    expect(prepared.independentCount).toBe(1)
    expect(prepared.linkedWorktreeCount).toBe(1)
    expect(prepared.unknownMetadataCount).toBe(1)
    expect(prepared.candidates.map((entry) => entry.path)).toEqual([
      '/home/dev/work/web',
      '/home/dev/work/worktrees/api-wt',
      '/home/dev/work/broken-pointer'
    ])
    expect([...prepared.defaultSelectedPaths]).toEqual(['/home/dev/work/web'])
    expect(
      formatScanCandidateRelativePath('/home/dev/work', '/home/dev/work/worktrees/api-wt')
    ).toBe('worktrees/api-wt')
  })

  it('collects linked paths strictly for the target host and ignores identical paths on other hosts', () => {
    const remoteHostId = 'runtime:linux-box'
    const anchorRepo: Repo = {
      id: 'anchor-1',
      path: '/home/dev/work',
      displayName: 'work',
      badgeColor: '#000',
      addedAt: 1,
      kind: 'folder',
      executionHostId: remoteHostId
    }
    const sameHostWeb: Repo = {
      id: 'web-repo',
      path: '/home/dev/work/web',
      displayName: 'web',
      badgeColor: '#000',
      addedAt: 2,
      kind: 'git',
      executionHostId: remoteHostId
    }
    const members: ProjectMember[] = [
      { id: 'm-anchor', displayName: 'work', kind: 'folder', repoId: 'anchor-1' },
      { id: 'm-remote-web', displayName: 'web', kind: 'git', repoId: 'web-repo' },
      {
        id: 'm-other-host-api',
        displayName: 'api',
        kind: 'git',
        sourcePath: '/home/dev/work/api',
        sourceHostId: 'local'
      },
      {
        id: 'm-other-host-repo',
        displayName: 'other',
        kind: 'git',
        repoId: 'local-only-repo',
        sourcePath: '/home/dev/work/other'
      },
      {
        id: 'm-same-host-cli',
        displayName: 'cli',
        kind: 'git',
        sourcePath: '/home/dev/work/cli',
        sourceHostId: remoteHostId
      }
    ]

    const linked = collectHostLinkedMemberPaths({
      members,
      sameHostRepoById: new Map([
        [anchorRepo.id, anchorRepo],
        [sameHostWeb.id, sameHostWeb]
      ]),
      repoHostId: remoteHostId,
      anchorRepo
    })

    expect([...linked].sort()).toEqual([
      '/home/dev/work',
      '/home/dev/work/cli',
      '/home/dev/work/web'
    ])
  })

  it('scopes matched repos to the target host and skips paths concurrently linked before confirm', () => {
    const remoteHostId = 'runtime:linux-box'
    const scan = makeScan([
      {
        path: '/home/dev/work/api',
        displayName: 'api',
        depth: 1,
        gitRemoteIdentity: {
          canonicalKey: 'github.com/acme/api',
          remoteName: 'origin',
          remoteUrl: 'git@github.com:acme/api.git'
        }
      },
      {
        path: '/home/dev/work/web',
        displayName: 'web',
        depth: 1
      },
      {
        path: '/home/dev/work/added-elsewhere',
        displayName: 'added-elsewhere',
        depth: 1
      }
    ])

    const repos: Repo[] = [
      // Same path on local host must NOT be matched when adding to runtime:linux-box.
      {
        id: 'local-api',
        path: '/home/dev/work/api',
        displayName: 'Local API',
        badgeColor: '#000',
        addedAt: 1,
        kind: 'git',
        executionHostId: 'local'
      },
      // Existing registered repo on the same remote host SHOULD be linked by repoId.
      {
        id: 'remote-web',
        path: '/home/dev/work/web',
        displayName: 'Remote Web',
        badgeColor: '#000',
        addedAt: 2,
        kind: 'git',
        executionHostId: remoteHostId,
        gitRemoteIdentity: {
          canonicalKey: 'github.com/acme/web',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/acme/web.git'
        }
      }
    ]

    const members = buildScannedProjectMembers({
      candidates: scan.repos,
      selectedPaths: new Set([
        '/home/dev/work/api',
        '/home/dev/work/web',
        '/home/dev/work/added-elsewhere'
      ]),
      repos,
      repoHostId: remoteHostId,
      existingLinkedPaths: new Set(['/home/dev/work/added-elsewhere/']),
      now: 1234
    })

    expect(members).toEqual([
      {
        id: 'member_1234_0',
        displayName: 'api',
        kind: 'git',
        sourcePath: '/home/dev/work/api',
        sourceHostId: remoteHostId,
        gitRemoteIdentity: {
          canonicalKey: 'github.com/acme/api',
          remoteName: 'origin',
          remoteUrl: 'git@github.com:acme/api.git'
        }
      },
      {
        id: 'member_1234_1',
        displayName: 'Remote Web',
        kind: 'git',
        repoId: 'remote-web',
        gitRemoteIdentity: {
          canonicalKey: 'github.com/acme/web',
          remoteName: 'origin',
          remoteUrl: 'https://github.com/acme/web.git'
        }
      }
    ])
  })

  it('skips candidates whose confirmation probe found them no longer Git repositories', () => {
    const members = buildScannedProjectMembers({
      candidates: [
        { path: '/home/dev/work/api', displayName: 'api', depth: 1 },
        { path: '/home/dev/work/web', displayName: 'web', depth: 1 }
      ],
      selectedPaths: new Set(['/home/dev/work/api', '/home/dev/work/web']),
      repos: [],
      repoHostId: 'runtime:linux-box',
      probedByPath: new Map([
        ['/home/dev/work/api', { kind: 'git' }],
        ['/home/dev/work/web', { kind: 'folder' }]
      ]),
      now: 1234
    })

    expect(members).toEqual([
      {
        id: 'member_1234_0',
        displayName: 'api',
        kind: 'git',
        sourcePath: '/home/dev/work/api',
        sourceHostId: 'runtime:linux-box'
      }
    ])
  })

  it('distinguishes offline, checking, unsupported, supported, and unprobed remote host states', () => {
    const makeEntry = (overrides: RemoteFolderScanStatusEntry): RemoteFolderScanStatusEntry => ({
      status: null,
      ...overrides
    })

    expect(
      resolveRemoteFolderScanAvailabilityFromStatus(
        undefined,
        PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY
      )
    ).toBe('needs-probe')

    expect(
      resolveRemoteFolderScanAvailabilityFromStatus(
        makeEntry({
          snapshot: { verification: 'checking', transport: 'connecting' }
        }),
        PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY
      )
    ).toBe('checking')

    expect(
      resolveRemoteFolderScanAvailabilityFromStatus(
        makeEntry({
          snapshot: { verification: 'unavailable', transport: 'disconnected' }
        }),
        PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY
      )
    ).toBe('offline')

    expect(
      resolveRemoteFolderScanAvailabilityFromStatus(
        makeEntry({
          status: { capabilities: [] },
          snapshot: { verification: 'verified', transport: 'ready' }
        }),
        PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY
      )
    ).toBe('unsupported')

    expect(
      resolveRemoteFolderScanAvailabilityFromStatus(
        makeEntry({
          status: { capabilities: [PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY] },
          snapshot: { verification: 'verified', transport: 'ready' }
        }),
        PROJECT_MEMBER_FOLDER_SCAN_RUNTIME_CAPABILITY
      )
    ).toBe('supported')
  })
})
