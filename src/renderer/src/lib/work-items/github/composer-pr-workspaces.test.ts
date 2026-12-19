import { describe, expect, it } from 'vitest'
import { wt } from '../../../../../shared/window-ownership/window-ownership.test-fixture'
import type { WorkspaceAttachment, Worktree } from '../../../../../shared/worktree/types'
import { findComposerPrWorkspaces } from './composer-pr-workspaces'

const pr: WorkspaceAttachment = {
  provider: 'github',
  type: 'pr',
  number: 42,
  url: 'https://github.com/example/project/pull/42'
}
const linked = (id: string, changes: Partial<Worktree> = {}): Worktree => ({
  ...wt(id, 'repo'),
  linkedItems: [pr],
  ...changes
})

describe('composer PR workspace identity boundary', () => {
  it('returns every eligible workspace, without crossing repository, provider, number or execution host', () => {
    const rows = [
      linked('first'),
      linked('second'),
      linked('other-checkout', { repoId: 'other' }),
      linked('remote', { hostId: 'ssh:server' }),
      linked('enterprise', {
        linkedItems: [{ ...pr, url: 'https://github.example.com/example/project/pull/42' }]
      }),
      linked('other-repo', {
        linkedItems: [{ ...pr, url: 'https://github.com/other/project/pull/42' }]
      }),
      linked('other-number', {
        linkedItems: [{ ...pr, number: 43, url: 'https://github.com/example/project/pull/43' }]
      }),
      linked('issue', {
        linkedItems: [{ ...pr, type: 'issue', url: 'https://github.com/example/project/issues/42' }]
      }),
      linked('gitea', { linkedItems: [{ ...pr, provider: 'gitea' }] }),
      linked('archived', { isArchived: true }),
      linked('removing', { removing: true, removalRecorded: true }),
      linked('unproven', { linkedItems: [], linkedPR: 42 })
    ]
    expect(findComposerPrWorkspaces(rows, 'repo', 'local', pr).map((row) => row.id)).toEqual([
      'first',
      'second'
    ])
    expect(findComposerPrWorkspaces(rows, 'repo', 'ssh:server', pr).map((row) => row.id)).toEqual([
      'remote'
    ])
  })

  it('preserves Enterprise ports and accepts proven source context without trusting malformed or inconsistent links', () => {
    const enterprise: WorkspaceAttachment = {
      ...pr,
      url: 'https://github.example.com:8443/Example/Project/pull/42/files?view=1#diff'
    }
    const rows = [
      linked('context', {
        linkedItems: [
          {
            ...pr,
            url: undefined,
            taskSourceContext: {
              kind: 'task-source',
              provider: 'github',
              projectId: 'p',
              hostId: 'local',
              projectHostSetupId: null,
              repoId: 'repo',
              providerIdentity: {
                provider: 'github',
                host: 'github.example.com:8443',
                owner: 'example',
                repo: 'project'
              },
              accountLabel: null
            }
          }
        ]
      }),
      linked('default-port', {
        linkedItems: [{ ...pr, url: 'https://github.example.com/example/project/pull/42' }]
      }),
      linked('mismatch', { linkedItems: [{ ...enterprise, number: 43 }] })
    ]
    expect(
      findComposerPrWorkspaces(rows, 'repo', 'local', enterprise).map((row) => row.id)
    ).toEqual(['context'])
    expect(
      findComposerPrWorkspaces(rows, 'repo', 'local', {
        ...pr,
        url: 'https://token@github.com/example/project/pull/42'
      })
    ).toEqual([])
    expect(findComposerPrWorkspaces(rows, 'repo', 'local', { ...pr, type: 'issue' })).toEqual([])
  })
})
