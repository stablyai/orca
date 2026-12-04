import {
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  ExternalConversationLink,
  SlackMirrorPost
} from '../../shared/connectors/external-conversation-link'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'

export function clientMessageIdOf(itemId: string): string | null {
  const identity = parseAgentJournalItemKey(itemId)
  return identity?.provider === 'orca' && 'clientMessageId' in identity
    ? identity.clientMessageId
    : null
}

function rekeyPosts(
  link: ExternalConversationLink,
  project: (key: string, post: SlackMirrorPost) => [string, SlackMirrorPost] | null
): ExternalConversationLink {
  let moves: Map<string, string> | undefined
  let posts: Record<string, SlackMirrorPost> | undefined
  for (const [key, post] of Object.entries(link.mirrorPosts ?? {})) {
    const moved = project(key, post)
    if (moved && moved[0] !== key) {
      moves ??= new Map()
      posts ??= { ...link.mirrorPosts }
      moves.set(key, moved[0])
      delete posts[key]
      posts[moved[0]] = moved[1]
    }
  }
  const aliases = moves
  if (!aliases || !posts) {
    return link
  }
  return {
    ...link,
    mirrorPosts: posts,
    ...(link.mirrorHeld
      ? {
          mirrorHeld: link.mirrorHeld.map((held) => ({
            ...held,
            waiting: held.waiting.map((key) => aliases.get(key) ?? key)
          }))
        }
      : {})
  }
}

// Older builds address Slack by the record key even if they discard the display association.
export function storeSlackMirrorKeys(link: ExternalConversationLink): ExternalConversationLink {
  return rekeyPosts(link, (key, { clientMessageId, ...post }) =>
    clientMessageId
      ? [agentJournalSubmissionKey(clientMessageId), { ...post, visibleItemId: key }]
      : null
  )
}

export function displaySlackMirrorKeys(link: ExternalConversationLink): ExternalConversationLink {
  return rekeyPosts(link, (key, { visibleItemId, ...post }) => {
    const clientMessageId = visibleItemId && clientMessageIdOf(key)
    return clientMessageId && visibleItemId && clientMessageIdOf(visibleItemId)
      ? [visibleItemId, { ...post, clientMessageId }]
      : null
  })
}

const displayLinks = new WeakMap<ExternalConversationLink[], ExternalConversationLink[]>()

export function displayFolderSlackMirrors(folder: FolderWorkspace): FolderWorkspace {
  const links = folder.externalConversations
  if (!links?.length) {
    return folder
  }
  let display = displayLinks.get(links)
  if (!display) {
    const projected = links.map((link) =>
      link?.source === 'slack' ? displaySlackMirrorKeys(link) : link
    )
    display = projected.some((link, index) => link !== links[index]) ? projected : links
    displayLinks.set(links, display)
  }
  return display === links ? folder : { ...folder, externalConversations: display }
}
