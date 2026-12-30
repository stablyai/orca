import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { forgetBotGroupNewsBefore } from './bot-group-read'

/** A member answered, here or on another computer: its group's row is unread. */
export async function markGroupUnread(
  runtime: OrcaRuntimeService,
  folderWorkspaceId: string,
  at: number
): Promise<void> {
  forgetBotGroupNewsBefore(runtime, folderWorkspaceId, at)
  const facts = runtime.parts.sidebar.sidebarFacts
  if (facts) {
    return facts.sortStamps.noteWorkspaceNews(folderWorkspaceKey(folderWorkspaceId), at)
  }
  // An answer's mail can be older than what the group did since.
  const current = runtime.parts.host
    .requireStore()
    .getFolderWorkspace(folderWorkspaceId)?.lastActivityAt
  await runtime.updateFolderWorkspace(folderWorkspaceId, {
    isUnread: true,
    lastActivityAt: Math.max(at, current ?? 0)
  })
}
