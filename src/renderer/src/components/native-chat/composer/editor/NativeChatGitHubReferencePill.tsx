import { Node, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { NativeChatGitHubReferenceChip } from '../../links/NativeChatGitHubReferenceChip'
import { GITHUB_REFERENCE_NODE } from '../../../../../../shared/native-chat/input/composer/native-chat-github-reference'

function GitHubReferencePill({ node, selected }: NodeViewProps): React.JSX.Element {
  const url = String(node.attrs.url)
  return (
    <NodeViewWrapper as="span" className="inline" contentEditable={false}>
      <NativeChatGitHubReferenceChip url={url} selected={selected} />
    </NodeViewWrapper>
  )
}

export const NativeChatGitHubReference = Node.create({
  name: GITHUB_REFERENCE_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ token: { default: '' }, url: { default: '' } }),
  addNodeView: () => ReactNodeViewRenderer(GitHubReferencePill),
  renderText: ({ node }) => node.attrs.token,
  renderHTML: ({ node }) => [
    'span',
    { 'data-native-chat-github-reference': node.attrs.url },
    node.attrs.token
  ]
})
