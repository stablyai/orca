import { describe, expect, it } from 'vitest'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import { rewriteWslMoveUiRouting } from './wsl-move-ui-routing-rewrite'
import type { WslMoveRewriteScope } from './wsl-move-rewrite-scope'

const LOCAL = 'app::C:\\trees\\app'
const HOST = 'app::\\\\wsl.localhost\\Ubuntu\\home\\me\\app'
const OTHER = 'other::C:\\trees\\other'

const scope: WslMoveRewriteScope = {
  inScope: (owner) => owner === LOCAL,
  repoInScope: () => false,
  isShownWorktree: () => false,
  worktreeId: (id) => (id === LOCAL ? HOST : id),
  path: (value) => value,
  destinationHostId: 'runtime:wsl%3AUbuntu'
}

describe('rewriteWslMoveUiRouting rightSidebarStateByWorktree', () => {
  it('adds the host copy beside the moved local entry and leaves others alone', () => {
    const moved = { open: true, tab: 'source-control' as const, width: 400 }
    const other = { open: false }
    const routed = rewriteWslMoveUiRouting(
      {
        ...getDefaultUIState(),
        rightSidebarStateByWorktree: { [LOCAL]: moved, [OTHER]: other }
      },
      scope
    )
    expect(routed.rightSidebarStateByWorktree).toEqual({
      [LOCAL]: moved,
      [HOST]: moved,
      [OTHER]: other
    })
  })

  it('changes nothing when no saved entry names a moved worktree', () => {
    const routed = rewriteWslMoveUiRouting(
      {
        ...getDefaultUIState(),
        rightSidebarStateByWorktree: { [OTHER]: { open: true } }
      },
      scope
    )
    expect(routed).not.toHaveProperty('rightSidebarStateByWorktree')
  })
})
