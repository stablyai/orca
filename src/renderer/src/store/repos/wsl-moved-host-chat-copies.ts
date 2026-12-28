/**
 * Moves once copied a project's chat tabs to its WSL host, but the chats' records stayed on this
 * computer, so the host's copy can never open. This window leaves such a tab out as it reads the
 * host's tabs; the host's own state is not touched.
 */
import type { WslMovedProject } from '../../../../shared/wsl-move/wsl-moved-project'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { withoutPublishedTabs } from '../../../../shared/workspace-layout/published-layout/published-tab-omission'

const NO_CHATS: ReadonlySet<string> = new Set()
const chatIdsByList = new WeakMap<readonly WslMovedProject[], ReadonlySet<string>>()

/** The chats of moved projects this computer keeps; their tabs on any host are dead copies. */
export function wslMovedLocalChatIds(
  projects: readonly WslMovedProject[] | undefined
): ReadonlySet<string> {
  if (!projects?.length) {
    return NO_CHATS
  }
  let ids = chatIdsByList.get(projects)
  if (!ids) {
    ids = new Set(projects.flatMap((project) => project.localChatIds ?? []))
    chatIdsByList.set(projects, ids)
  }
  return ids
}

export function withoutWslMovedChatCopies(
  layout: PublishedWorkspaceLayout,
  localChatIds: ReadonlySet<string>
): PublishedWorkspaceLayout {
  if (localChatIds.size === 0) {
    return layout
  }
  const copies = layout.tabs.filter(
    (tab) => tab.kind === 'agent-session' && localChatIds.has(tab.entityId)
  )
  return copies.length > 0
    ? withoutPublishedTabs(layout, new Set(copies.map((tab) => tab.id)))
    : layout
}
