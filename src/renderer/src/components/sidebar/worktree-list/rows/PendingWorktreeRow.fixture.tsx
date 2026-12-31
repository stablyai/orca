import { defineFixture } from '@/component-fixtures/component-fixture'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from '@/components/sidebar/worktree-card-slot-fixture-seeds'
import { getWorktreeCardContentIndent } from './indentation'
import { PendingWorktreeRow } from './PendingWorktreeRow'

type Patch = Partial<Omit<PendingWorktreeCreation, 'request'>> & {
  request?: Partial<PendingWorktreeCreation['request']>
}

const NAMED = { name: 'ui-fixes', nameWasGenerated: false }

const PATCHES: Record<string, Patch> = {
  unnamed: {},
  selected: { checkoutProgress: { percent: 62, completed: 1_240, total: 2_000 } },
  named: { phase: 'fetching', request: NAMED },
  failed: {
    status: 'error',
    error: 'A branch named ui-fixes already exists in this repository',
    request: NAMED
  }
}

const NEIGHBOR: WorkspaceSeed = { id: 'wt-neighbor', name: 'docs-typo-sweep', agents: [] }

function pending(creationId: string, { request, ...patch }: Patch): PendingWorktreeCreation {
  return {
    creationId,
    phase: 'creating',
    status: 'creating',
    startedAt: 0,
    indeterminate: false,
    loaderVisible: true,
    request: {
      repoId: FIXTURE_REPO.id,
      name: 'swordtail',
      nameWasGenerated: true,
      setupDecision: 'inherit',
      agent: 'claude',
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null,
      ...request
    },
    ...patch
  }
}

const now = Date.now()
const neighbor = makeWorktree(NEIGHBOR, now)

function states(layout: 'cards' | 'threads') {
  return defineFixture({
    width: 280,
    setup: () => seedWorkspaces([NEIGHBOR], now),
    store: {
      activePendingCreationId: 'selected',
      pendingWorktreeCreations: Object.fromEntries(
        Object.entries(PATCHES).map(([id, patch]) => [id, pending(id, patch)])
      )
    },
    render: () => (
      <div className="bg-worktree-sidebar py-2 text-worktree-sidebar-foreground">
        {layout === 'cards' ? (
          <WorktreeCard
            worktree={neighbor}
            repo={FIXTURE_REPO}
            isActive={false}
            flushSurface
            contentIndent={getWorktreeCardContentIndent({
              isGrouped: true,
              groupDepth: 0,
              lineageDepth: 0
            })}
          />
        ) : null}
        <div className="flex flex-col gap-0.5 px-1">
          {[...Object.keys(PATCHES), 'other-computer'].map((id) => (
            <PendingWorktreeRow key={id} creationId={id} repoName="orca" layout={layout} />
          ))}
        </div>
      </div>
    )
  })
}

export const cards = states('cards')
export const threads = states('threads')
