import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** A member answered, here or on another computer: its group's row is unread. */
export async function markGroupUnread(
  runtime: OrcaRuntimeService,
  folderWorkspaceId: string,
  at: number,
  lastActivityAt = 0
): Promise<void> {
  const facts = runtime.parts.sidebar.sidebarFacts
  if (facts) {
    return facts.sortStamps.noteWorkspaceNews(folderWorkspaceKey(folderWorkspaceId), at)
  }
  await runtime.updateFolderWorkspace(folderWorkspaceId, {
    isUnread: true,
    lastActivityAt: Math.max(at, lastActivityAt)
  })
}
