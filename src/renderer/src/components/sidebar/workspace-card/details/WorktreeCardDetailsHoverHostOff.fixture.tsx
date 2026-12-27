import type { AppState } from '@/store/types'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorkspaceAttachment } from '#shared/worktree/types'
import { makeWorktree } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import type { WorktreeCardPrDisplay } from '@/lib/workspace/references/worktree-card-pr-display'
import { WorktreeCardDetailsHover } from './WorktreeCardMeta'
import { useWorktreeCardDetailsHoverControl } from './worktree-card-details-hover-state'

const HOST = 'wsl-host'
const noop = (): void => {}

const store: Partial<AppState> = {
  runtimeEnvironments: [
    {
      id: HOST,
      name: 'Ubuntu',
      createdAt: 0,
      updatedAt: 0,
      lastUsedAt: null,
      runtimeId: null,
      endpoints: [],
      preferredEndpointId: 'e',
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
    }
  ],
  wslHostStatuses: {
    [HOST]: { environmentId: HOST, distro: 'Ubuntu', state: 'distro-stopped', detail: null }
  }
}

const review: WorktreeCardPrDisplay = {
  provider: 'github',
  number: 802,
  title: 'Retry failed invoice exports',
  state: 'open',
  status: 'success',
  url: 'https://github.com/example/sample/pull/802'
}

function HostOffHover({ linkedItems }: { linkedItems: WorkspaceAttachment[] }): React.JSX.Element {
  const control = useWorktreeCardDetailsHoverControl()
  return (
    <div style={{ height: 260 }}>
      <WorktreeCardDetailsHover
        workspace={makeWorktree('r::/home/me/sample', 'Invoice exports', { linkedItems })}
        repo={{
          id: 'r',
          path: '/home/me/sample',
          displayName: 'sample',
          badgeColor: '#6366f1',
          addedAt: 0,
          executionHostId: toRuntimeExecutionHostId(HOST)
        }}
        issue={null}
        linearIssue={null}
        review={review}
        comment={null}
        onManageLinks={noop}
        onOpenReviewInOrca={noop}
        hoverControl={{ ...control, hoverOpen: true }}
        openDelay={0}
      >
        <span style={{ display: 'inline-block', width: 1, height: 1 }} />
      </WorktreeCardDetailsHover>
    </div>
  )
}

async function contentLoaded(): Promise<void> {
  await import('./WorktreeCardHoverContent')
  await new Promise((resolve) => setTimeout(resolve, 400))
}

export const branchReview = defineFixture({
  width: 400,
  store,
  interact: contentLoaded,
  render: () => <HostOffHover linkedItems={[]} />
})

export const reviewBesideLink = defineFixture({
  width: 400,
  store,
  interact: contentLoaded,
  render: () => (
    <HostOffHover
      linkedItems={[
        {
          provider: 'github',
          type: 'pr',
          number: 801,
          url: 'https://github.com/example/sample/pull/801'
        }
      ]}
    />
  )
})
