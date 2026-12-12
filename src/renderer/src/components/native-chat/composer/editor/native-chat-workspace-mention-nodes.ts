import { ReactNodeViewRenderer, Node, type JSONContent } from '@tiptap/react'
import {
  folderWorkspaceMentionToken,
  newWorktreeMentionToken,
  repoMentionToken,
  splitWorkspaceMentions,
  worktreeMentionToken
} from '../../../../../../shared/bots/bot-workspace-mention-context'
import { NativeChatWorkspaceMentionPill } from './NativeChatWorkspaceMentionPill'

export const WORKSPACE_MENTION_NODE = 'nativeChatWorkspaceMention'

export function workspaceMentionLeafString(
  attrs: Readonly<Record<string, unknown>> | undefined
): string {
  const kind = String(attrs?.kind ?? 'repo')
  const id = String(attrs?.id ?? '')
  const name = String(attrs?.name ?? '')
  const server = typeof attrs?.server === 'string' && attrs.server ? attrs.server : undefined
  if (kind === 'worktree') {
    return worktreeMentionToken({ id, label: name }, server)
  }
  if (kind === 'folder') {
    return folderWorkspaceMentionToken({ id, name }, server)
  }
  if (kind === 'new-worktree') {
    return newWorktreeMentionToken(id ? { id, displayName: name } : undefined, server)
  }
  return repoMentionToken({ id, displayName: name }, server)
}

export function workspaceMentionContent(text: string): JSONContent[] {
  return splitWorkspaceMentions(text).map((ws): JSONContent =>
    typeof ws === 'string'
      ? { type: 'text', text: ws }
      : {
          type: WORKSPACE_MENTION_NODE,
          attrs: {
            kind: ws.kind,
            id: ws.kind === 'new-worktree' ? (ws.repoId ?? '') : ws.id,
            name: ws.name,
            server: ws.server ?? ''
          }
        }
  )
}

export const NativeChatWorkspaceMention = Node.create({
  name: WORKSPACE_MENTION_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addNodeView: () => ReactNodeViewRenderer(NativeChatWorkspaceMentionPill),
  addAttributes: () => ({
    kind: { default: 'repo' },
    id: { default: '' },
    name: { default: '' },
    server: { default: '' }
  }),
  renderText: ({ node }) => workspaceMentionLeafString(node.attrs),
  renderHTML: ({ node }) => [
    'span',
    { 'data-native-chat-workspace-mention': `${node.attrs.kind}:${node.attrs.id}` },
    workspaceMentionLeafString(node.attrs)
  ]
})
