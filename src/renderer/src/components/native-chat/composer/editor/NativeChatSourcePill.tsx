import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { CircleDot, GitMerge, GitPullRequest } from 'lucide-react'
import { JiraIcon } from '@/components/icons/JiraIcon'
import { LinearIcon } from '@/components/icons/LinearIcon'
import { NativeChatPromptPill } from './NativeChatPromptPill'

export function NativeChatSourcePill({ node, selected }: NodeViewProps): React.JSX.Element {
  const token = String(node.attrs.token)
  const title = String(node.attrs.title)
  const kind = String(node.attrs.kind)
  return (
    <NodeViewWrapper as="span" className="inline" contentEditable={false}>
      <NativeChatPromptPill
        icon={kind === 'github-pr' ? GitPullRequest : kind === 'gitlab-mr' ? GitMerge : CircleDot}
        avatar={
          kind === 'linear' ? (
            <LinearIcon className="size-3.5" />
          ) : kind === 'jira' ? (
            <JiraIcon className="size-3.5" />
          ) : undefined
        }
        label={token}
        spokenLabel={title ? `${token} ${title}` : undefined}
        title={title || undefined}
        selected={selected}
        data-native-chat-source={token}
      />
    </NodeViewWrapper>
  )
}
