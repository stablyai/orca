import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import {
  makeRepo,
  makeTerminalTab as tab,
  makeWorktree
} from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import WorktreeCard from '../../workspace-card/surface/WorktreeCard'
import { FlatTerminalsRow } from './FlatTerminalsRow'

const repo = { ...makeRepo(), displayName: 'orca' }
const main = makeWorktree('wt-main', 'main', { branch: 'refs/heads/main', isMainWorktree: true })
const feature = makeWorktree('wt-feature', 'sidebar-tidy', {
  branch: 'refs/heads/fix/hide-git-details',
  linkedPR: 65719
})
const tabsByWorktree = {
  [main.id]: [tab('t1', main.id, 'claude - review PRs')],
  [feature.id]: [tab('t2', feature.id, 'pnpm dev'), tab('t3', feature.id, 'claude - sidebar')]
}
const store = (hideGitDetails: boolean) => ({
  settings: {
    ...getDefaultSettings('/home/fixture'),
    experimentalNewWorktreeCardStyle: true,
    hideGitDetails
  },
  repos: [repo],
  worktreesByRepo: { [repo.id]: [main, feature] },
  worktreeCardProperties: ['status', 'branch', 'pr'] as const,
  tabsByWorktree
})
const cards = (
  <div className="flex flex-col gap-1 bg-worktree-sidebar p-2 text-worktree-sidebar-foreground">
    {[main, feature].map((worktree) => (
      <WorktreeCard
        key={worktree.id}
        worktree={worktree}
        repo={repo}
        isActive={worktree.id === main.id}
        nativeDragEnabled={false}
      />
    ))}
  </div>
)

/** Before: Git details shown. */
export const cardsGitShown = defineFixture({
  width: 320,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture store subset.
  store: store(false) as never,
  render: () => cards
})

/** After (titles and glyphs): cards named by terminal, no branch or PR glyphs. */
export const cardsGitHidden = defineFixture({
  width: 320,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture store subset.
  store: store(true) as never,
  render: () => cards
})

/** After (flat): project -> terminals, no worktree layer. */
export const flatTerminals = defineFixture({
  width: 320,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture store subset.
  store: store(true) as never,
  render: () => (
    <div className="bg-worktree-sidebar p-2 text-worktree-sidebar-foreground">
      <div className="px-2 py-1 text-xs font-medium uppercase text-muted-foreground">orca</div>
      {[main, feature].map((worktree) => (
        <FlatTerminalsRow
          key={worktree.id}
          worktree={worktree}
          rowKey={`wt:${worktree.id}`}
          isActiveWorktree={worktree.id === feature.id}
          isMultiSelected={false}
          contentIndent={8}
          onContextMenuSelect={() => [worktree]}
          onImmediateActivate={() => {}}
        />
      ))}
    </div>
  )
})
