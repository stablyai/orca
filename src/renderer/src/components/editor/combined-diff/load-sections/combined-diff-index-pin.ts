import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'

// A commit or unstage can retire the index oid a status-triggered reload targeted; HEAD-vs-index
// would then replace the reviewed body with an empty diff. Unknown status cannot prove that.
export function isRetiredIndexPin(
  section: Pick<DiffSection, 'diffResult' | 'error'> | undefined,
  liveStatus: readonly GitStatusEntry[] | undefined,
  path: string,
  indexPin: string | undefined
): boolean {
  return (
    indexPin !== undefined &&
    Boolean(section?.diffResult) &&
    !section?.error &&
    liveStatus !== undefined &&
    !liveStatus.some(
      (row) => row.area === 'staged' && row.path === path && row.indexOid === indexPin
    )
  )
}
