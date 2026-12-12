import { useMemo, type JSX } from 'react'
import { Folder, GitBranch } from 'lucide-react'
import {
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { notifyAiVaultChatMoved } from '../scanning/ai-vault-chat-moved'
import { moveOrcaChatToWorkspace } from '@/lib/agent-session/chat-move/orca-chat-move'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

type MoveOption = { workspaceId: string; label: string; path: string; folder: boolean }

/** Picks the project, on the chat's own host, that a closed chat moves to. */
export function AiVaultSessionMoveDialog({
  session,
  sessionId,
  currentWorkspaceId,
  open,
  onOpenChange
}: {
  session: Pick<AiVaultSession, 'executionHostId' | 'hostPairingRevision'>
  sessionId: string
  /** Where the chat is filed now; not offered. */
  currentWorkspaceId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
}): JSX.Element {
  const t = useTranslate()
  const worktrees = useAllWorktrees()
  const repoMap = useRepoMap()
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const projectGroups = useAppStore((s) => s.projectGroups)
  const options = useMemo((): MoveOption[] => {
    const onChatHost = (hostId: string | undefined): boolean =>
      (hostId ?? LOCAL_EXECUTION_HOST_ID) === session.executionHostId
    const fromWorktrees = worktrees
      .filter(
        (worktree) =>
          onChatHost(worktree.hostId) && !worktree.isArchived && !isFloatingWorkspaceId(worktree.id)
      )
      .map((worktree) => {
        const project = repoMap.get(worktree.repoId)?.displayName
        return {
          workspaceId: worktree.id,
          label:
            project && project !== worktree.displayName
              ? `${project} / ${worktree.displayName}`
              : worktree.displayName,
          path: worktree.path,
          folder: false
        }
      })
    const fromFolders = folderWorkspaces
      .filter((workspace) => onChatHost(getFolderWorkspaceHostId(workspace, projectGroups)))
      .map((workspace) => ({
        workspaceId: folderWorkspaceKey(workspace.id),
        label: workspace.name,
        path: workspace.folderPath,
        folder: true
      }))
    return [...fromWorktrees, ...fromFolders]
      .filter((option) => option.workspaceId !== currentWorkspaceId)
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [
    currentWorkspaceId,
    folderWorkspaces,
    projectGroups,
    repoMap,
    session.executionHostId,
    worktrees
  ])
  const move = (option: MoveOption): void => {
    onOpenChange(false)
    void moveOrcaChatToWorkspace(
      {
        hostId: session.executionHostId,
        sessionId,
        ...(session.hostPairingRevision !== undefined
          ? { pairingRevision: session.hostPairingRevision }
          : {})
      },
      option.workspaceId,
      option.label
    ).then((moved) => {
      if (moved) {
        notifyAiVaultChatMoved()
      }
    })
  }
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('chats.move.title', 'Move Chat to Project')}
      description={t('chats.move.description', 'Pick the project this chat belongs to.')}
      contentClassName="w-[520px]"
    >
      <CommandInput placeholder={t('chats.move.search', 'Search projects...')} />
      <CommandList>
        <CommandEmpty>{t('chats.move.empty', 'No matching projects.')}</CommandEmpty>
        {options.map((option) => {
          const Icon = option.folder ? Folder : GitBranch
          return (
            <CommandItem
              key={option.workspaceId}
              value={`${option.label} ${option.path} ${option.workspaceId}`}
              selection="palette"
              onSelect={() => move(option)}
            >
              <span className="flex min-w-0 flex-1 items-start gap-3">
                <Icon className="mt-0.5 size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{option.label}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {option.path}
                  </span>
                </span>
              </span>
            </CommandItem>
          )
        })}
      </CommandList>
    </CommandDialog>
  )
}
