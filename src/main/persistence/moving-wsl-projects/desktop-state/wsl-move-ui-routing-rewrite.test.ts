import { describe, expect, it } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import {
  ACTIVITY_HIDDEN_SOURCES_LIMIT,
  formatActivitySourceKey
} from '#shared/agent-status/presentation/activity-hidden-sources'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { WslMoveRewriteScope } from './wsl-move-rewrite-scope'
import { rewriteWslMoveUiRouting } from './wsl-move-ui-routing-rewrite'

const HOST = toRuntimeExecutionHostId('wsl:Ubuntu')

const scope: WslMoveRewriteScope = {
  inScope: () => false,
  repoInScope: (id) => id === 'moved',
  groupInScope: (id) => id === 'team',
  isShownWorktree: () => true,
  worktreeId: (id) => id,
  path: (value) => value,
  destinationHostId: HOST
}

describe('rewriteWslMoveUiRouting hidden sources', () => {
  it('keeps a group hidden here when a merged project frees the slot its host copy takes', () => {
    const others = Array.from(
      { length: ACTIVITY_HIDDEN_SOURCES_LIMIT - 3 },
      (_, index) => `repo:other-${index}`
    )
    const hostRepo = formatActivitySourceKey('repo', 'moved', HOST)
    const hostGroup = formatActivitySourceKey('group', 'team', HOST)
    const routed = rewriteWslMoveUiRouting(
      {
        ...getDefaultPersistedState('/tmp').ui,
        activityInboxHiddenSources: [...others, 'repo:moved', hostRepo, 'group:team']
      },
      scope
    )
    expect(routed.activityInboxHiddenSources).toEqual([
      ...others,
      hostRepo,
      'group:team',
      hostGroup
    ])
  })
})
