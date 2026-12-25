import { useMemo, type JSX } from 'react'
import { Folder, GitBranch } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  CommandDialog,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { reownNativeChatComposerDraft } from '../../../native-chat/drafts/native-chat-composer-draft-reown'
import { structuredAgentSessionDraftScopeKey } from '../../../native-chat/drafts/native-chat-draft-scope'
import { dropRetiredChatTab } from '@/lib/agent-session/chat-move/drop-retired-chat-tab'
import { notifyAiVaultChatMoved } from '../scanning/ai-vault-chat-moved'
import { worktreeMoveWslDistro } from './ai-vault-move-destination-distro'
import { activateAiVaultStructuredSession } from '@/lib/agent-session/open/activate-ai-vault-structured-session'
import { moveOrcaChatToWorkspace } from '@/lib/agent-session/chat-move/orca-chat-move'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { parseWslUncPath } from '../../../../../../shared/file-access/wsl-paths'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'

type MoveOption = { workspaceId: string; label: string; path: string; folder: boolean }

/** Picks the project, on the chat's own host, that a chat moves to. */
export function AiVaultSessionMoveDialog({
  session,
  sessionId,
  currentWorkspaceId,
  open,
  onOpenChange,
  proposedWorkspaceId,
  closeOpen = false
}: {
  session: Pick<
    AiVaultSession,
    'agent' | 'executionHostId' | 'hostPairingRevision' | 'accountWslDistro'
  >
  sessionId: string
  /** Where the chat is filed now; shown, not pickable. */
  currentWorkspaceId: string | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The chat is open in a tab: the host stops it, if idle, and it reopens in the new project. */
  closeOpen?: boolean
  proposedWorkspaceId?: string
}): JSX.Element | null {
  const t = useTranslate()
  const worktrees = useAllWorktrees()
  const repoMap = useRepoMap()
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const projectGroups = useAppStoreKey('projectGroups')
  // A worktree's distro comes from its project's runtime, so a change there re-filters the list.
  const projects = useAppStoreKey('projects')
  const settings = useAppStoreKey('settings')
  // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- the picker orders every project by its last visit
  const lastVisitedAtByWorktreeId = useAppStoreKey('lastVisitedAtByWorktreeId')
  const options = useMemo((): MoveOption[] => {
    const onChatHost = (hostId: string | undefined): boolean =>
      (hostId ?? LOCAL_EXECUTION_HOST_ID) === session.executionHostId
    // The host refuses another WSL distro (or native vs WSL), so it is never offered.
    const chatDistro = session.accountWslDistro?.toLowerCase() ?? null
    const inChatDistro = (distro: string | null | undefined): boolean =>
      distro !== undefined && (distro?.toLowerCase() ?? null) === chatDistro
    const fromWorktrees = worktrees
      .filter(
        (worktree) =>
          onChatHost(worktree.hostId) &&
          inChatDistro(worktreeMoveWslDistro({ projects, settings }, worktree.id)) &&
          !worktree.isArchived &&
          !isFloatingWorkspaceId(worktree.id)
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
      .filter(
        (workspace) =>
          onChatHost(getFolderWorkspaceHostId(workspace, projectGroups)) &&
          inChatDistro(parseWslUncPath(workspace.folderPath)?.distro ?? null) &&
          !workspace.isArchived
      )
      .map((workspace) => ({
        workspaceId: folderWorkspaceKey(workspace.id),
        label: workspace.name,
        path: workspace.folderPath,
        folder: true
      }))
    // The current project leads; the rest follow most recently visited first, then by name.
    const visitedAt = (option: MoveOption): number =>
      lastVisitedAtByWorktreeId[option.workspaceId] ?? 0
    return [...fromWorktrees, ...fromFolders].sort(
      (a, b) =>
        Number(b.workspaceId === currentWorkspaceId) -
          Number(a.workspaceId === currentWorkspaceId) ||
        visitedAt(b) - visitedAt(a) ||
        a.label.localeCompare(b.label)
    )
  }, [
    currentWorkspaceId,
    lastVisitedAtByWorktreeId,
    folderWorkspaces,
    projectGroups,
    projects,
    repoMap,
    session.accountWslDistro,
    session.executionHostId,
    settings,
    worktrees
  ])
  const openIn = (workspaceId: string | null): Promise<boolean> =>
    workspaceId === null
      ? Promise.resolve(false)
      : activateAiVaultStructuredSession({
          agent: session.agent,
          executionHostId: session.executionHostId,
          structuredSession: { sessionId, workspaceId }
        })
  // A failed reopen says so and offers the same open again.
  const reopen = (workspaceId: string | null): void => {
    void openIn(workspaceId).then((opened) => {
      if (!opened) {
        toast.error(t('chats.move.reopenFailed', "The chat didn't reopen"), {
          action: {
            label: t('chats.move.openChat', 'Open Chat'),
            onClick: () => reopen(workspaceId)
          }
        })
      }
    })
  }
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
      option.label,
      closeOpen ? undefined : () => void openIn(option.workspaceId),
      { closeOpen, reopenInPlace: () => reopen(currentWorkspaceId) }
    ).then(async (moved) => {
      if (!moved) {
        return
      }
      notifyAiVaultChatMoved()
      // The unsent draft was written for the old workspace; removing that one must not delete it.
      reownNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(sessionId), {
        workspaceId: option.workspaceId,
        executionHostId: session.executionHostId
      })
      if (closeOpen) {
        await dropRetiredChatTab(currentWorkspaceId, sessionId)
        reopen(option.workspaceId)
      }
    })
  }
  if (proposedWorkspaceId !== undefined) {
    const target = options.find((option) => option.workspaceId === proposedWorkspaceId)
    if (!closeOpen || !target || target.workspaceId === currentWorkspaceId) {
      return null
    }
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{target.label}</p>
          <p className="break-all text-xs text-chat-foreground-faint" dir="ltr">
            {target.path}
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={() => move(target)}>
          {t('chats.move.confirmProposal', 'Move this chat here')}
        </Button>
      </div>
    )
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
              disabled={option.workspaceId === currentWorkspaceId}
              onSelect={() => move(option)}
            >
              <span className="flex min-w-0 flex-1 items-start gap-3">
                <Icon className="mt-0.5 size-4 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{option.label}</span>
                    {option.workspaceId === currentWorkspaceId ? (
                      <span className="shrink-0 rounded border border-border bg-muted px-1.5 py-px text-[9px] font-medium leading-none text-muted-foreground">
                        {t('chats.move.current', 'Current')}
                      </span>
                    ) : null}
                  </span>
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
