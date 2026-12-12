import { useContext } from 'react'
import { NodeViewWrapper, type NodeViewProps } from '@tiptap/react'
import { Folder, FolderGit2, FolderX, GitBranch, GitBranchPlus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceMention } from '../../../../../../shared/bots/bot-workspace-mention-context'
import { NativeChatWorkspaceMentionTargetContext } from '../../native-chat-room-context'
import { NativeChatPromptPill } from './NativeChatPromptPill'

function isWorkspaceMentionKind(value: unknown): value is WorkspaceMention['kind'] {
  return value === 'repo' || value === 'worktree' || value === 'folder' || value === 'new-worktree'
}

export function NativeChatWorkspaceMentionPill({
  node,
  selected
}: NodeViewProps): React.JSX.Element {
  const t = useTranslate()
  const rawKind = node.attrs.kind
  const kind: WorkspaceMention['kind'] = isWorkspaceMentionKind(rawKind) ? rawKind : 'repo'
  const id = String(node.attrs.id ?? '')
  const server = String(node.attrs.server ?? '') || undefined
  const fallbackName = String(node.attrs.name ?? '')
  const target = useContext(NativeChatWorkspaceMentionTargetContext)(kind, id, server)

  const label =
    target?.label ??
    (kind === 'new-worktree'
      ? id
        ? fallbackName
        : t('bots.chat.newWorktree', 'New worktree')
      : fallbackName)
  const missing = target?.missing === true
  const icon = missing
    ? FolderX
    : kind === 'worktree'
      ? GitBranch
      : kind === 'new-worktree'
        ? GitBranchPlus
        : kind === 'folder' || target?.isFolder
          ? Folder
          : FolderGit2

  const prefix =
    kind === 'repo'
      ? t('bots.chat.workspacePillRepo', 'Repo')
      : kind === 'worktree'
        ? t('bots.chat.workspacePillWorktree', 'Worktree')
        : kind === 'folder'
          ? t('bots.chat.workspacePillFolder', 'Folder')
          : t('bots.chat.workspacePillNewWorktree', 'New worktree')

  const displayLabel = kind === 'new-worktree' && !id ? prefix : label
  const detail =
    kind === 'new-worktree' && id
      ? t('bots.chat.workspacePillNewWorktreeDetail', 'New worktree')
      : target?.detail
  const title = missing
    ? t('bots.chat.workspaceMissingTitle', '{{name}}: no longer exists on this host', {
        name: label
      })
    : target?.path
      ? `${prefix}: ${label}${detail ? ` (${detail})` : ''} — ${target.path}`
      : `${prefix}: ${label}`

  return (
    <NodeViewWrapper
      as="span"
      className="inline"
      contentEditable={false}
      data-native-chat-workspace-mention={`${kind}:${id}`}
      data-workspace-state={missing ? 'missing' : undefined}
    >
      <NativeChatPromptPill
        icon={icon}
        label={displayLabel}
        detail={detail}
        muted={missing}
        selected={selected}
        title={title}
        spokenLabel={`${prefix}: ${label}${detail ? `, ${detail}` : ''}`}
      />
    </NodeViewWrapper>
  )
}
