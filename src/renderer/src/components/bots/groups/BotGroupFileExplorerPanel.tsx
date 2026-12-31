import React, { useMemo } from 'react'
import { ChevronDown, FolderOpen, FolderTree } from 'lucide-react'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey } from '@/lib/bot-hosts'
import { useSourceControlWatchConsumer } from '@/lib/editor/external-changes/watching/source-control-watch-consumers'
import { FileExplorer } from '@/components/right-sidebar/right-sidebar-panel-loaders'
import {
  botGroupWorkspaceCandidateKey,
  type BotGroupLinkedWorkspaceCandidate
} from './bot-group-project-workspace'
import { useBotGroupLinkedWorkspace } from './use-bot-group-linked-workspace'

function BotGroupWorkspacePicker({
  candidates,
  selected,
  onSelect
}: {
  candidates: readonly BotGroupLinkedWorkspaceCandidate[]
  selected: BotGroupLinkedWorkspaceCandidate
  onSelect: (workspaceKey: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const selectedKey = botGroupWorkspaceCandidateKey(selected)
  return (
    <div
      data-bot-group-workspace-picker=""
      className="flex h-8 min-h-8 items-center gap-1 border-b border-border px-2"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="min-w-0"
            aria-label={t('bots.groups.files.switchWorkspace', 'Switch project workspace')}
          >
            <FolderTree className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate" title={selected.worktreePath}>
              {selected.label}
            </span>
            <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          collisionPadding={8}
          className="w-72 max-w-[calc(100vw-1rem)]"
        >
          <DropdownMenuRadioGroup value={selectedKey} onValueChange={onSelect}>
            {candidates.map((candidate) => {
              const candidateKey = botGroupWorkspaceCandidateKey(candidate)
              return (
                <DropdownMenuRadioItem key={candidateKey} value={candidateKey}>
                  <span className="min-w-0 truncate" title={candidate.worktreePath}>
                    {candidate.label}
                  </span>
                </DropdownMenuRadioItem>
              )
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export function BotGroupFileExplorerPanel({
  group,
  placementWorkspaceId,
  onMount,
  fallback,
  recoveryEnabled
}: {
  group: BotGroup
  placementWorkspaceId: string | null
  onMount?: () => void
  fallback: React.ReactNode
  recoveryEnabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { resolution, selectWorkspaceKey } = useBotGroupLinkedWorkspace(group)
  const watchKey = `bot-group-explorer:${botRefKey(group)}`
  const watchTarget = useMemo(
    () =>
      resolution.status === 'resolved'
        ? {
            worktreeId: resolution.selected.worktreeId,
            worktreePath: resolution.selected.worktreePath,
            connectionId: resolution.selected.connectionId ?? undefined,
            runtimeEnvironmentId: resolution.selected.runtimeEnvironmentId
          }
        : null,
    [resolution]
  )
  useSourceControlWatchConsumer(watchKey, watchTarget)

  if (resolution.status === 'unavailable') {
    const title =
      resolution.reason === 'no-linked-project'
        ? t('bots.groups.files.noLinkedProjectTitle', 'No linked project workspace')
        : t('bots.groups.files.workspaceUnavailableTitle', 'Project workspace unavailable')
    const description =
      resolution.reason === 'no-linked-project'
        ? t(
            'bots.groups.files.noLinkedProjectDescription',
            'Link a member bot to a project to browse its workspace files here.'
          )
        : resolution.projectName
          ? t(
              'bots.groups.files.projectWorkspaceUnavailableDescription',
              'No available workspace was found for {{projectName}} on this host.',
              { projectName: resolution.projectName }
            )
          : t(
              'bots.groups.files.workspaceUnavailableDescription',
              'The linked project workspace is unavailable on this host.'
            )
    return (
      <div
        data-bot-group-files-empty={resolution.reason}
        className="flex h-full flex-col items-center justify-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground"
      >
        <FolderOpen className="size-5 shrink-0" />
        <p className="text-sm font-medium text-foreground">{title}</p>
        <p className="max-w-60 text-pretty text-muted-foreground">{description}</p>
      </div>
    )
  }

  const workspacePicker =
    resolution.candidates.length > 1 ? (
      <BotGroupWorkspacePicker
        candidates={resolution.candidates}
        selected={resolution.selected}
        onSelect={selectWorkspaceKey}
      />
    ) : null

  return (
    <FileExplorer.WithFallback
      onMount={onMount}
      fallback={fallback}
      recoveryEnabled={recoveryEnabled}
      targetWorktreeId={resolution.selected.worktreeId}
      targetHostId={resolution.selected.hostId}
      placementWorkspaceId={placementWorkspaceId}
      toolbarHeader={workspacePicker}
    />
  )
}
