import { useState } from 'react'
import type {
  NestedRepoCandidate,
  NestedRepoScanResult
} from '../../../../../../shared/project/groups/project-group-types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ScanProjectMembersDialog } from './ScanProjectMembersDialog'

const candidates: NestedRepoCandidate[] = [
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
    depth: 1,
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/web',
      remoteName: 'origin',
      remoteUrl: 'git@github.com:acme/web.git'
    }
  },
  {
    path: '/home/dev/work/worktrees/api-task-1',
    displayName: 'api-task-1',
    depth: 2,
    isLinkedWorktree: true
  }
]

const scan: NestedRepoScanResult = {
  selectedPath: '/home/dev/work',
  selectedPathKind: 'non_git_folder',
  repos: candidates,
  truncated: false,
  timedOut: false,
  stopped: false,
  durationMs: 18,
  maxDepth: 3,
  maxRepos: 100,
  timeoutMs: 15_000
}

function PreviewHarness(): React.JSX.Element {
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
    () => new Set(['/home/dev/work/api', '/home/dev/work/web'])
  )
  return (
    <ScanProjectMembersDialog
      open
      onOpenChange={() => {}}
      scan={scan}
      candidates={candidates}
      alreadyLinkedCount={1}
      selectedPaths={selectedPaths}
      onSelectedPathsChange={setSelectedPaths}
      hostLabel="linux-build-box"
      saving={false}
      onConfirm={() => {}}
    />
  )
}

export const remoteHostPreview = defineFixture({
  width: 640,
  render: () => <PreviewHarness />
})
