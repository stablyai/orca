// @vitest-environment happy-dom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceAttachment } from '../../../../../../shared/worktree/types'
import { getWorkspaceAttachmentKey } from '../../../../../../shared/workspace-attachments/workspace-attachment-normalization'
import {
  referenceRepo,
  referenceReview,
  referenceWorkspace
} from './workspace-reference-fixtures.test-support'
import { getWorkspaceReferenceRequest } from './workspace-reference-details'
import { canReadWorkspaceReferenceReview } from './workspace-reference-review-source'
import { getUnstoredLiveReviewRow } from './workspace-hover-attachments'
import { useWorkspaceReferenceDetails } from './use-workspace-reference-details'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each([
  {
    name: 'different Enterprise web ports',
    storedHost: 'git.example.com:8443',
    remoteUrl: 'https://git.example.com:9443/acme/orca.git',
    canonicalKey: 'git.example.com/acme/orca',
    liveUrl: 'https://git.example.com:9443/acme/orca/pull/7',
    matches: false
  },
  {
    name: 'fork/upstream transient',
    storedHost: 'github.com',
    remoteUrl: 'https://github.com/acme/orca.git',
    canonicalKey: 'github.com/acme/orca',
    liveUrl: 'https://github.com/fork/orca/pull/7',
    matches: false
  },
  {
    name: 'matching web identity with a different SSH port',
    storedHost: 'git.example.com:8443',
    remoteUrl: 'ssh://git@git.example.com:2222/acme/orca.git',
    canonicalKey: 'git.example.com/acme/orca',
    liveUrl: 'https://git.example.com:8443/acme/orca/pull/7',
    matches: true
  },
  {
    name: 'legacy link with no proven identity',
    storedHost: undefined,
    remoteUrl: 'https://github.com/acme/orca.git',
    canonicalKey: 'github.com/acme/orca',
    liveUrl: 'https://github.com/fork/orca/pull/7',
    matches: true
  }
])('preserves stored proof through provisional details: $name', (scenario) => {
  const stored: WorkspaceAttachment = {
    provider: 'github',
    type: 'pr',
    number: 7,
    taskSourceContext: scenario.storedHost
      ? {
          kind: 'task-source',
          provider: 'github',
          projectId: 'project',
          hostId: LOCAL_EXECUTION_HOST_ID,
          providerIdentity: {
            provider: 'github',
            host: scenario.storedHost,
            owner: 'acme',
            repo: 'orca'
          }
        }
      : undefined
  }
  const workspace = { ...referenceWorkspace, linkedPR: null, linkedItems: [stored] }
  const repo = {
    ...referenceRepo,
    gitRemoteIdentity: {
      canonicalKey: scenario.canonicalKey,
      remoteName: 'origin',
      remoteUrl: scenario.remoteUrl
    }
  }
  const live = referenceReview(7, { url: scenario.liveUrl })
  const request = getWorkspaceReferenceRequest(stored, workspace, repo)

  expect(canReadWorkspaceReferenceReview(request, 'github')).toBe(true)
  const { result } = renderHook(() => useWorkspaceReferenceDetails(workspace, repo, live, false))
  const detail = result.current[getWorkspaceAttachmentKey(stored)]
  const liveRow = getUnstoredLiveReviewRow([stored], live, result.current)

  if (scenario.matches) {
    expect(detail?.url).toBe(scenario.liveUrl)
    expect(liveRow).toBeNull()
  } else {
    expect(detail).toBeUndefined()
    expect(liveRow?.url).toBe(scenario.liveUrl)
  }
})
