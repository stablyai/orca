import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeCardProperty } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import { FIXTURE_REPO, makeWorktree } from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from './WorktreeCard'

const now = Date.now()
const workspace: Worktree = {
  ...makeWorktree({ id: 'details-row', name: 'deploy-preview', agents: [] }, now),
  comment: 'Preview ready for review',
  cliProvenance: { kind: 'created-by-cli', createdAt: now },
  linkedItems: [
    {
      provider: 'github',
      type: 'issue',
      number: 123,
      url: 'https://github.com/stablyai/orca/issues/123'
    }
  ]
}

const REMOTE_REPO = {
  ...FIXTURE_REPO,
  id: 'repo-remote-host',
  executionHostId: 'runtime:env-win' as const
}

function fixture(
  properties: WorktreeCardProperty[] = [
    'status',
    'branch',
    'host',
    'issue',
    'comment',
    'cli',
    'ports'
  ],
  {
    remote = false,
    hostContextLabel = 'Build server',
    width = 320
  }: { remote?: boolean; hostContextLabel?: string; width?: number } = {}
) {
  const repo = remote ? REMOTE_REPO : FIXTURE_REPO
  const item = remote ? { ...workspace, repoId: repo.id } : workspace
  return defineFixture({
    width,
    setup: () =>
      useAppStore.setState((state) => ({
        repos: [repo],
        worktreesByRepo: { [repo.id]: [item] },
        settings: state.settings
          ? {
              ...state.settings,
              experimentalNewWorktreeCardStyle: true
            }
          : null,
        worktreeCardProperties: properties,
        workspacePortScan: {
          key: 'details-row',
          result: {
            platform: 'unknown',
            scannedAt: now,
            ports: [
              {
                kind: 'workspace',
                id: 'preview',
                bindHost: '127.0.0.1',
                connectHost: 'localhost',
                port: 3000,
                protocol: 'http',
                owner: {
                  worktreeId: item.id,
                  repoId: item.repoId,
                  displayName: item.displayName,
                  path: item.path,
                  confidence: 'cwd'
                }
              }
            ]
          }
        }
      })),
    render: () => (
      <WorktreeCard
        worktree={item}
        repo={repo}
        isActive={false}
        hideRepoBadge={!remote}
        hostContextLabel={hostContextLabel}
        nativeDragEnabled={false}
      />
    )
  })
}

export const shown = fixture()
export const hostOnlyOnSecondRow = fixture(['status', 'host'], {
  remote: true,
  hostContextLabel: 'windows-high-spec',
  width: 240
})
// One line: the host takes what the title leaves, and the hover card names it in full.
export const hostOnSingleLine = defineFixture({
  ...hostOnlyOnSecondRow,
  store: { settings: { ...getDefaultSettings('/home/fixture'), worktreeCardSingleLine: true } }
})
export const displayOptionsOff = fixture(['status'])
// Nothing on Line 2: the indicators stay on the title line.
export const shownIndicatorsOnly = fixture(['status', 'issue', 'comment', 'cli', 'ports'])
export const withConflict = defineFixture({
  ...fixture(['status', 'issue', 'comment', 'cli', 'ports']),
  store: { gitConflictOperationByWorktree: { [workspace.id]: 'cherry-pick' } }
})
