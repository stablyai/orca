import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { getWorkspaceAttachments } from '../../../../../shared/workspace-attachments/workspace-attachments'
import {
  getWorkspaceReferenceIdentity,
  parseWorkspaceReferenceUrl
} from '../../../../../shared/workspace-attachments/workspace-reference-identity'
export function CnbWorkspaceLink({ url, title }: { url: string; title: string }) {
  const t = useTranslate(),
    [busy, setBusy] = useState(false)
  const { workspace, host } = useAppStore(
    useShallow((s) => ({
      workspace: selectKnownWorktreeById(s, s.activeWorktreeId),
      host: s.activeWorkspaceExecutionHostId
    }))
  )
  if (!workspace) {
    return null
  }
  const items = getWorkspaceAttachments(workspace)
  const reference = parseWorkspaceReferenceUrl(url, 'cnb')
  const identity = getWorkspaceReferenceIdentity(reference)
  const linked = items.some((item) => getWorkspaceReferenceIdentity(item) === identity)
  return (
    <DropdownMenuItem
      disabled={linked || busy}
      onSelect={async (event) => {
        event.preventDefault()
        setBusy(true)
        try {
          const result = await useAppStore.getState().updateWorktreeMeta(
            workspace.id,
            {
              linkedItemsBase: items,
              linkedItems: [...items, { ...reference, title }]
            },
            { executionHostId: host ?? undefined }
          )
          if (!result.ok) {
            toast.error(result.error)
          }
        } catch (e) {
          toast.error(String(e))
        }
        setBusy(false)
      }}
    >
      {linked ? t('tasks.cnb.linked', 'Linked workspace') : t('tasks.cnb.link', 'Link workspace')} ·{' '}
      {workspace.displayName || workspace.branch || workspace.path}
    </DropdownMenuItem>
  )
}
