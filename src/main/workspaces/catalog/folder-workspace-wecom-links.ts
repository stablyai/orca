import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ExternalConversationLink } from '../../../shared/connectors/external-conversation-link'
import { linksOf } from '../../external-conversations/external-conversation-link-parser'

type Folder = Pick<FolderWorkspace, 'id' | 'externalConversations'>

export function collectWeComLinks(
  folders: readonly Folder[]
): Record<string, ExternalConversationLink[]> | undefined {
  const entries: [string, ExternalConversationLink[]][] = []
  for (const folder of folders) {
    const links = folder.externalConversations?.filter((link) => link?.source === 'wecom')
    if (links?.length) {
      entries.push([folder.id, links])
    }
  }
  return entries.length ? Object.fromEntries(entries) : undefined
}

export function hydrateWeComLinks<T extends Folder>(
  folders: T[],
  stored: Record<string, unknown> | undefined
): T[] {
  if (!stored) {
    return folders
  }
  for (const folder of folders) {
    if (!Object.hasOwn(stored, folder.id)) {
      continue
    }
    const current = linksOf(folder.externalConversations)
    const panes = new Set(current.map((link) => link.paneKey))
    const conversations = new Set(
      current.filter((link) => link.source === 'wecom').map((link) => link.externalId)
    )
    for (const link of linksOf(stored[folder.id])) {
      if (
        link.source !== 'wecom' ||
        !link.bot ||
        panes.has(link.paneKey) ||
        conversations.has(link.externalId)
      ) {
        continue
      }
      panes.add(link.paneKey)
      conversations.add(link.externalId)
      current.push(link)
    }
    folder.externalConversations = current
  }
  return folders
}
