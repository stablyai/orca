import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  isGitStatusEntry,
  type CombinedDiffFileTreeEntry
} from '../resolve-changes/combined-diff-section-identity'

// A status-triggered reload targets one index oid. A staged section whose row lost it (commit,
// unstage) would refetch HEAD-vs-index as an empty diff over the review; an unstaged section is
// retired only when its own row no longer carries the pin. Unknown status cannot prove either.
export function isRetiredIndexPin(
  section: Pick<DiffSection, 'diffResult' | 'error'> | undefined,
  readLiveStatus: () => readonly GitStatusEntry[] | undefined,
  entry: CombinedDiffFileTreeEntry,
  indexPin: string | undefined
): boolean {
  if (indexPin === undefined || !isGitStatusEntry(entry) || !section?.diffResult || section.error) {
    return false
  }
  const liveStatus = readLiveStatus()
  return (
    liveStatus !== undefined &&
    !liveStatus.some(
      (row) => row.area === entry.area && row.path === entry.path && row.indexOid === indexPin
    )
  )
}

// A load consumes its status-triggered pin; encoding reloads carry none.
export function takeIndexPin(
  pins: Map<number, string>,
  index: number,
  encodingChanged: boolean
): string | undefined {
  const pin = pins.get(index)
  pins.delete(index)
  return encodingChanged ? undefined : pin
}
