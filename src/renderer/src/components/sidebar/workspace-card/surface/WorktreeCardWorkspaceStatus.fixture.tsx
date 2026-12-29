import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { cloneDefaultWorkspaceStatuses } from '#shared/workspace/status/workspace-statuses'
import type { WorktreeCardProperty } from '#shared/ui-chrome/ui-chrome-types'
import { FIXTURE_REPO, makeWorktree, seedWorkspaces } from '../../worktree-card-slot-fixture-seeds'
import WorktreeCard from './WorktreeCard'

const NOW = 1_796_900_000_000
const STATUSES = [
  ...cloneDefaultWorkspaceStatuses(),
  { id: 'blocked', label: 'Waiting for security sign-off', color: 'rose', icon: 'ban' }
]
const NAMES = ['fix-login-redirect', 'add-export-button', 'speed-up-search', 'migrate-webhooks']
// The last card has no stored status, so it reads as the default one.
const ROWS = [...STATUSES.map((status) => status.id), undefined].map((workspaceStatus, index) => ({
  ...makeWorktree({ id: `status-${index}`, name: NAMES[index % NAMES.length], agents: [] }, NOW),
  workspaceStatus
}))

function statusFixture({
  width = 280,
  v2 = true,
  hideWorkspaceStatus = false,
  properties = ['status', 'inline-agents', 'branch', 'workspace-status']
}: {
  width?: number
  v2?: boolean
  hideWorkspaceStatus?: boolean
  properties?: WorktreeCardProperty[]
} = {}) {
  return defineFixture({
    width: width + 32,
    setup: () => {
      seedWorkspaces(
        [
          {
            id: ROWS[1].id,
            name: ROWS[1].displayName,
            agents: [{ agentType: 'claude', state: 'working', minutesAgo: 2 }]
          }
        ],
        NOW
      )
      useAppStore.setState((state) => ({
        repos: [FIXTURE_REPO],
        worktreesByRepo: { [FIXTURE_REPO.id]: ROWS },
        workspaceStatuses: STATUSES,
        worktreeCardProperties: properties,
        agentActivityDisplayMode: 'compact',
        settings: state.settings
          ? {
              ...state.settings,
              experimentalNewWorktreeCardStyle: true,
              experimentalWorktreeCardV2: v2
            }
          : null
      }))
    },
    render: () => (
      <div className="space-y-0.5 bg-worktree-sidebar px-1 py-1.5" style={{ width }}>
        {ROWS.map((worktree, index) => (
          <WorktreeCard
            key={worktree.id}
            worktree={worktree}
            repo={FIXTURE_REPO}
            isActive={index === 1}
            showProjectNameBadge={index === 2}
            hideWorkspaceStatus={hideWorkspaceStatus}
            flushSurface
            nativeDragEnabled={false}
          />
        ))}
      </div>
    )
  })
}

export const minimal = statusFixture()
export const minimalNarrow = statusFixture({ width: 200 })
export const minimalStatusOnly = statusFixture({ properties: ['status', 'workspace-status'] })
export const prFocused = statusFixture({ v2: false })
export const groupedByStatus = statusFixture({ hideWorkspaceStatus: true })
