import type React from 'react'
import { FileText, MessageSquare, SquareTerminal } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { CommandItem } from '@/components/ui/command'
import { PaletteRecentTabStatusDot } from '@/components/cmd-j/palette-live-status'
import { getPaletteHostBadge } from '@/components/cmd-j/palette-host-badge'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceTabPaletteItem } from '../worktree-jump-palette-model'
import type { WorktreeJumpPaletteController } from '../use-worktree-jump-palette-controller'
import {
  HighlightedText,
  PaletteHostBadgeChip,
  PaletteLocationChip,
  PaletteOpenTabPrimaryLine,
  PaletteRowShortcutBadge
} from './worktree-jump-palette-row-content'
import { usePaletteBotChat } from './use-palette-bot-chat'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { formatPaletteSessionAge } from '@/components/cmd-j/palette-session-age'
import { resolvePaletteRepoForWorktree } from '@/lib/workspace/search/palette-repo-resolution'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { WindowMarkerBadge } from '@/components/window-ownership/WindowMarkerBadge'
import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import {
  getWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'

export function WorktreeJumpPaletteWorkspaceTabRow({
  entry,
  renderKey,
  controller
}: {
  entry: WorkspaceTabPaletteItem
  renderKey: string
  controller: WorktreeJumpPaletteController
}): React.JSX.Element {
  const t = useTranslate()
  const result = entry.result
  const workspaceTabWorktree = controller.resolveWorktree(result.worktreeId, result.executionHostId)
  const workspaceTabRepo = workspaceTabWorktree
    ? resolvePaletteRepoForWorktree(
        workspaceTabWorktree,
        controller.repoMap,
        controller.repoByHostIdentity
      )
    : undefined
  const workspaceTabRepoName = workspaceTabRepo?.displayName ?? result.repoName
  const tabExecutionHostId =
    result.executionHostId ?? (workspaceTabRepo && getRepoExecutionHostId(workspaceTabRepo))
  const workspaceTabHostBadge = getPaletteHostBadge(
    tabExecutionHostId,
    controller.hostOptions,
    controller.hostFilterActive
  )
  const ownershipIndex = useWindowOwnershipIndex()
  const markerWindowKey =
    (result.ownerWindowKey && result.ownerWindowKey !== currentWindowKey()
      ? result.ownerWindowKey
      : null) ?? getWorkspaceMarkerWindowKey(result.worktreeId, tabExecutionHostId, ownershipIndex)
  const recentRow = controller.recentTabRowByItem.get(entry) ?? null
  // A bot's own chat leads with the bot, whose name is also its home workspace's.
  const bot = usePaletteBotChat(result)
  const botNameRanges = bot && result.worktreeName === bot.name ? result.worktreeRanges : []
  const fallback = bot ? (
    <BotAvatar bot={bot} className="size-4 rounded text-[9px]" />
  ) : result.occupantAgent ? (
    <span className="inline-flex" data-agent-icon={result.occupantAgent} aria-hidden="true">
      <AgentIcon agent={result.occupantAgent} size={14} />
    </span>
  ) : result.contentType === 'terminal' ? (
    <SquareTerminal className="size-3.5" aria-hidden="true" />
  ) : result.contentType === 'agent-session' ? (
    <MessageSquare className="size-3.5" aria-hidden="true" />
  ) : (
    <FileText className="size-3.5" aria-hidden="true" />
  )
  const sessionAge = formatPaletteSessionAge(
    result.lastActiveAt ?? null,
    controller.paletteNowMs,
    t
  )

  return (
    <CommandItem
      value={renderKey}
      onSelect={() => controller.handleSelectItem(entry)}
      shape="palette-row"
    >
      <div className="flex h-5 w-4 shrink-0 items-center justify-center self-start text-muted-foreground/85">
        <PaletteRecentTabStatusDot row={recentRow} fallback={fallback} />
      </div>
      <div className="min-w-0 flex-1 overflow-hidden">
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0 flex-1 overflow-hidden">
            <PaletteOpenTabPrimaryLine
              title={bot ? bot.name : result.title}
              titleRanges={bot ? botNameRanges : result.titleRanges}
              secondary={
                bot ? (
                  <>
                    <HighlightedText text={result.title} matchRanges={result.titleRanges} />
                    {result.secondaryText ? (
                      <>
                        {' · '}
                        <HighlightedText
                          text={result.secondaryText}
                          matchRanges={result.secondaryRanges}
                        />
                      </>
                    ) : null}
                  </>
                ) : undefined
              }
              secondaryText={result.secondaryText}
              secondaryRanges={result.secondaryRanges}
              secondaryMatches={result.secondaryMatches}
              elideSecondaryPathHead={isEditorTabContentType(result.contentType)}
              sessionAge={sessionAge}
              leadingBadges={
                <>
                  {result.isCurrentTab && (
                    <span className="shrink-0 self-center rounded-[6px] border border-border/60 bg-background/45 px-1.5 py-px text-[9px] font-medium leading-normal text-muted-foreground/88">
                      {t('auto.components.WorktreeJumpPalette.52404f8096', 'Current Tab')}
                    </span>
                  )}
                  {!result.isCurrentTab && result.isCurrentWorktree && (
                    <span className="shrink-0 self-center rounded-[6px] border border-border/60 bg-background/45 px-1.5 py-px text-[9px] font-medium leading-normal text-muted-foreground/88">
                      {t('auto.components.WorktreeJumpPalette.c5081f2814', 'Current Worktree')}
                    </span>
                  )}
                </>
              }
            />
            {result.typeAliasMatches.length ? (
              <span className="sr-only">
                {result.typeAliasMatches.map((match) => match.text).join(', ')}
              </span>
            ) : null}
          </div>
          <div className="flex min-w-0 max-w-[40%] items-center justify-end gap-1.5">
            {markerWindowKey ? <WindowMarkerBadge windowKey={markerWindowKey} /> : null}
            <PaletteHostBadgeChip badge={workspaceTabHostBadge} />
            <PaletteLocationChip
              repoName={bot && workspaceTabRepoName === bot.name ? '' : workspaceTabRepoName}
              repoRanges={result.repoRanges}
              repoColor={workspaceTabRepo?.badgeColor}
              worktreeName={bot && result.worktreeName === bot.name ? '' : result.worktreeName}
              worktreeRanges={result.worktreeRanges}
            />
            <PaletteRowShortcutBadge
              index={controller.recentTabShortcutIndexByItem.get(entry)}
              modifierKeys={controller.digitShortcutModifiers}
            />
          </div>
        </div>
      </div>
    </CommandItem>
  )
}
