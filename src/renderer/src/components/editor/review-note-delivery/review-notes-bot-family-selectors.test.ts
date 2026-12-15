import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  collectChatTreeRunningWorktreeIdentitiesKey,
  createExtraWorktreesSelector,
  type ExtraWorktreeLookupState
} from './review-notes-bot-family-selectors'

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo::/tmp/shared-wt',
    repoId: 'repo',
    displayName: 'shared-wt',
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    path: '/tmp/shared-wt',
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    ...overrides
  }
}

function makeLookupState(worktreesByRepo: Record<string, Worktree[]>): ExtraWorktreeLookupState {
  return {
    activeWorktreeId: null,
    activeWorkspaceExecutionHostId: null,
    worktreesByRepo,
    folderWorkspaces: [],
    detectedWorktreesByRepo: {},
    floatingWorkspacePath: null,
    repos: [],
    projectGroups: []
  }
}

describe('review-notes-bot-family-selectors', () => {
  const remoteHostA = toRuntimeExecutionHostId('server-a')
  const remoteHostB = toRuntimeExecutionHostId('server-b')
  const sharedId = 'repo::/tmp/shared-wt'

  it('selects the matching host copy when multiple hosts share a worktreeId and defaults missing hostId to local', () => {
    const remoteCopyA = makeWorktree({
      id: sharedId,
      repoId: 'repo-remote-a',
      hostId: remoteHostA,
      displayName: 'Remote A Copy'
    })
    const localCopy = makeWorktree({
      id: sharedId,
      repoId: 'repo-local',
      hostId: LOCAL_EXECUTION_HOST_ID,
      displayName: 'Local Copy'
    })
    const remoteCopyB = makeWorktree({
      id: sharedId,
      repoId: 'repo-remote-b',
      hostId: remoteHostB,
      displayName: 'Remote B Copy'
    })

    // Place remote copies ahead of local so an unqualified first-match lookup would return the wrong host.
    const state = makeLookupState({
      'repo-remote-a': [remoteCopyA],
      'repo-remote-b': [remoteCopyB],
      'repo-local': [localCopy]
    })

    const remoteKey = collectChatTreeRunningWorktreeIdentitiesKey({
      chats: [
        {
          running: [
            {
              key: 'w-remote-b',
              title: 'Remote B worker',
              state: 'running',
              startedAt: 1,
              worktreeId: sharedId,
              hostId: remoteHostB
            }
          ]
        }
      ],
      sourceWorktreeId: 'repo::/tmp/other',
      sourceHostId: LOCAL_EXECUTION_HOST_ID,
      botHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(createExtraWorktreesSelector(remoteKey)(state)).toEqual([remoteCopyB])

    // Worker without hostId on a local bot must resolve to the local copy, not the first-in-index remote copy.
    const localKey = collectChatTreeRunningWorktreeIdentitiesKey({
      chats: [
        {
          running: [
            {
              key: 'w-local',
              title: 'Local worker',
              state: 'running',
              startedAt: 2,
              worktreeId: sharedId
            }
          ]
        }
      ],
      sourceWorktreeId: 'repo::/tmp/other',
      sourceHostId: LOCAL_EXECUTION_HOST_ID,
      botHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(createExtraWorktreesSelector(localKey)(state)).toEqual([localCopy])

    // Bare key fallback also selects the local copy rather than the first index entry.
    expect(createExtraWorktreesSelector(sharedId)(state)).toEqual([localCopy])

    // Running workers on two hosts with the same worktreeId stay distinct; source exclusion is host-qualified.
    const bothHostsKey = collectChatTreeRunningWorktreeIdentitiesKey({
      chats: [
        {
          running: [
            {
              key: 'w-local-same-as-source',
              title: 'Local source worker',
              state: 'running',
              startedAt: 1,
              worktreeId: sharedId
            },
            {
              key: 'w-remote-a',
              title: 'Remote A worker',
              state: 'running',
              startedAt: 2,
              worktreeId: sharedId,
              hostId: remoteHostA
            },
            {
              key: 'w-remote-b',
              title: 'Remote B worker',
              state: 'running',
              startedAt: 3,
              worktreeId: sharedId,
              hostId: remoteHostB
            }
          ]
        }
      ],
      sourceWorktreeId: sharedId,
      sourceHostId: LOCAL_EXECUTION_HOST_ID,
      botHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(createExtraWorktreesSelector(bothHostsKey)(state)).toEqual([remoteCopyA, remoteCopyB])
  })
})
