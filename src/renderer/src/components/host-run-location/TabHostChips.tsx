import { HostRunLocationChip } from './HostRunLocationChip'
import { useGroupTabHosts } from './tab-group-hosts'

/** One chip at the strip's end while every terminal and chat of the group runs on one host. */
export function TabStripHostChip({
  worktreeId,
  groupId
}: {
  worktreeId: string
  groupId: string
}): React.JSX.Element | null {
  const { shared } = useGroupTabHosts(worktreeId, groupId)
  return shared ? <HostRunLocationChip hostId={shared} className="ml-auto mr-1.5 my-auto" /> : null
}

/** A tab's own chip, only in a group whose tabs run on different hosts. */
export function TabHostChip({
  worktreeId,
  groupId,
  unifiedTabId
}: {
  worktreeId: string
  groupId: string
  unifiedTabId: string
}): React.JSX.Element | null {
  const hostId = useGroupTabHosts(worktreeId, groupId).perTab?.get(unifiedTabId)
  return hostId ? <HostRunLocationChip hostId={hostId} className="mr-1 max-w-24" /> : null
}
