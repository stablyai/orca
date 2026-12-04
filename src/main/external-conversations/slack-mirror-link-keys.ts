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
    ...(Array.isArray(link.mirrorHeld)
      ? {
          mirrorHeld: link.mirrorHeld.map((held) =>
            Array.isArray(held?.waiting)
              ? { ...held, waiting: held.waiting.map((key: string) => aliases.get(key) ?? key) }
              : held
          )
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
  return rekeyPosts(link, (key, post) => {
    const id = post?.visibleItemId
    const clientMessageId = typeof id === 'string' && clientMessageIdOf(key)
    if (!clientMessageId || typeof id !== 'string' || !clientMessageIdOf(id)) {
      return null
    }
    const { visibleItemId: _storageKey, ...display } = post
    return [id, { ...display, clientMessageId }]
  })
}

const displayLinks = new WeakMap<ExternalConversationLink[], ExternalConversationLink[]>()
const displayedLink = new WeakMap<ExternalConversationLink, ExternalConversationLink>()

export function displayFolderSlackMirrors(folder: FolderWorkspace): FolderWorkspace {
  const links = folder.externalConversations
  if (!links?.length) {
    return folder
  }
  let display = displayLinks.get(links)
  if (!display) {
    const projected = links.map((link) => {
      if (link?.source !== 'slack') {
        return link
      }
      const known = displayedLink.get(link)
      if (known) {
        return known
      }
      const current = displaySlackMirrorKeys(link)
      displayedLink.set(link, current)
      return current
    })
    display = projected.some((link, index) => link !== links[index]) ? projected : links
    displayLinks.set(links, display)
  }
  return display === links ? folder : { ...folder, externalConversations: display }
}
