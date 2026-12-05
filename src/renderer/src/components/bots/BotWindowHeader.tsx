import React, { useState } from 'react'
import {
  AppWindow,
  ArrowLeft,
  Copy,
  Loader2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Settings,
  Trash2,
  Unplug,
  UserPlus
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WorktreeTitleInlineRename } from '@/components/sidebar/workspace-card/identity/WorktreeTitleInlineRename'
import { useTranslate } from '@/i18n/use-translate'
import { updateBot } from '@/lib/bot-catalog'
import { useBotHostDown } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import {
  currentWindowKey,
  focusWindowByKey,
  releaseWindowItem
} from '@/lib/workspace/ownership/window-ownership-client'
import { useSharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  MAIN_WINDOW_KEY,
  type BotWindowClaim
} from '../../../../shared/window-ownership/window-claims'
import { BotAvatar } from './BotAvatar'
import { botErrorMessage } from './bot-presentation'
import { openBotFromSidebar } from './BotRow'
import { botHostDownText } from './BotRowActivityLine'
import { openBotSettings } from './bot-settings-open'
import { BotShareMark, useBotShareLine } from './sharing/BotShareMark'
import { BotTeamShareDialogHost } from './team-share/BotTeamShareDialogHost'
import { useBotPanelSharing } from './team-share/use-bot-panel-sharing'
import { BotWindowStatusLine } from './BotWindowStatusLine'
import { useDeleteBot } from './use-delete-bot'

function BotWindowActionsMenu({
  bot,
  home,
  offline,
  readOnly,
  onRename,
  onShare
}: {
  bot: Bot | null
  home: FolderWorkspace | null
  offline: boolean
  readOnly: boolean
  onRename?: () => void
  onShare?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const handleMoveBack = (): void => {
    void releaseWindowItem(currentWindowKey()).catch((error: unknown) => {
      toast.error(
        error instanceof Error
          ? error.message
          : t('sidebar.botWindow.moveBackFailed', 'Could not move bot back to main window.')
      )
    })
  }
  const handleShowMainWindow = (): void => {
    void focusWindowByKey(MAIN_WINDOW_KEY).catch((error: unknown) => {
      console.warn('[ownership] Focus main window failed:', error)
    })
  }
  const runBotMutation = (work: Promise<unknown>): void => {
    work.catch((error: unknown) => toast.error(botErrorMessage(error)))
  }

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              data-bot-window-actions=""
              aria-label={t('sidebar.botWindow.actions', 'Bot window actions')}
            >
              <MoreHorizontal className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {t('sidebar.botWindow.actions', 'Bot window actions')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" sideOffset={4} className="min-w-60">
        <DropdownMenuItem onSelect={handleMoveBack}>
          <ArrowLeft className="size-3.5" />
          {t('sidebar.windowMenu.moveBackToMainWindow', 'Move Back to Main Window')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={handleShowMainWindow}>
          <AppWindow className="size-3.5" />
          {t('sidebar.projectWindow.showMainWindow', 'Show Main Window')}
        </DropdownMenuItem>
        {bot && !readOnly ? (
          <BotOwnerMenuItems
            bot={bot}
            home={home}
            offline={offline}
            onRename={onRename}
            onShare={onShare}
            runBotMutation={runBotMutation}
          />
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function BotOwnerMenuItems({
  bot,
  home,
  offline,
  onRename,
  onShare,
  runBotMutation
}: {
  bot: Bot
  home: FolderWorkspace | null
  offline: boolean
  onRename?: () => void
  onShare?: () => void
  runBotMutation: (work: Promise<unknown>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const handleDelete = useDeleteBot(bot)
  return (
    <>
      <DropdownMenuSeparator />
      {onRename ? (
        <DropdownMenuItem disabled={offline} onSelect={onRename}>
          <Pencil className="size-3.5" />
          {t('bots.row.rename', 'Rename')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        disabled={offline}
        onSelect={() => runBotMutation(updateBot(bot, { paused: !bot.paused }))}
      >
        {bot.paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
        {bot.paused ? t('bots.row.resume', 'Resume bot') : t('bots.row.pause', 'Pause bot')}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => openBotSettings(bot.id)}>
        <Settings className="size-3.5" />
        {t('bots.row.settings', 'Bot settings…')}
      </DropdownMenuItem>
      {onShare ? (
        <DropdownMenuItem disabled={offline} onSelect={onShare}>
          <UserPlus className="size-3.5" />
          {t('bots.row.share', 'Share…')}
        </DropdownMenuItem>
      ) : null}
      {home?.folderPath ? (
        <DropdownMenuItem onSelect={() => window.api.ui.writeClipboardText(home.folderPath)}>
          <Copy className="size-3.5" />
          {t('bots.row.copyPath', 'Copy Path')}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        variant="destructive"
        disabled={offline}
        onSelect={() => void handleDelete()}
      >
        <Trash2 className="size-3.5" />
        {t('bots.row.delete', 'Delete bot')}
      </DropdownMenuItem>
    </>
  )
}

function LoadedBotWindowHeader({
  bot,
  home,
  onOpenHome
}: {
  bot: Bot
  home: FolderWorkspace | null
  onOpenHome: () => void
}): React.JSX.Element {
  const down = useBotHostDown(bot.hostId)
  const offline = down !== null
  const readOnly = useSharedBotHostOf(bot.hostId) !== null
  const shareLine = useBotShareLine(bot)
  const { sharing, setSharing, sharingOffered } = useBotPanelSharing()
  const [renameRequested, setRenameRequested] = useState(false)
  const [renaming, setRenaming] = useState(false)

  const handleOpenHome = (event: React.MouseEvent): void => {
    if (renaming || event.detail > 1) {
      return
    }
    openBotFromSidebar(bot, onOpenHome)
  }

  return (
    <>
      <div
        data-bot-window-header=""
        data-bot-window-bot-id={bot.id}
        data-bot-window-host-id={bot.hostId}
        className="flex shrink-0 items-center gap-2.5 px-2.5 pt-1.5 pb-2"
      >
        <button
          type="button"
          className={cn(
            'shrink-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-worktree-sidebar-ring',
            (bot.paused || offline) && 'opacity-60'
          )}
          onClick={handleOpenHome}
          aria-label={bot.name}
        >
          <BotAvatar bot={bot} className="size-9 rounded-lg text-sm" />
        </button>

        <div
          className={cn(
            'flex min-w-0 flex-1 flex-col justify-center',
            !renaming && 'cursor-pointer'
          )}
          onClick={handleOpenHome}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <WorktreeTitleInlineRename
              displayName={bot.name}
              className="text-[13px] font-semibold leading-5 text-worktree-sidebar-foreground"
              editingClassName="flex-1"
              onEditingChange={setRenaming}
              onRename={async (name) => {
                try {
                  await updateBot(bot, { name })
                } catch (error) {
                  throw new Error(botErrorMessage(error))
                }
              }}
              disabled={offline || readOnly}
              titleWrapper={(title) => title}
              beginEditing={renameRequested}
              onBeginEditingConsumed={() => setRenameRequested(false)}
            />
            {shareLine ? <BotShareMark line={shareLine} /> : null}
          </div>
          <BotWindowStatusLine bot={bot} />
        </div>

        <BotWindowActionsMenu
          bot={bot}
          home={home}
          offline={offline}
          readOnly={readOnly}
          onRename={() => setRenameRequested(true)}
          onShare={sharingOffered ? () => setSharing('people') : undefined}
        />
      </div>

      {sharing === 'people' ? (
        <BotTeamShareDialogHost bot={bot} onClose={() => setSharing(null)} />
      ) : null}
    </>
  )
}

/** Top header inside a bot window's sidebar naming the claimed bot, its live status, and window actions. */
export const BotWindowHeader = React.memo(function BotWindowHeader({
  bot,
  home,
  claim,
  onOpenHome
}: {
  bot: Bot | null
  home: FolderWorkspace | null
  claim: BotWindowClaim | null
  onOpenHome: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const down = useBotHostDown(claim?.hostId ?? LOCAL_EXECUTION_HOST_ID)

  if (bot) {
    return <LoadedBotWindowHeader bot={bot} home={home} onOpenHome={onOpenHome} />
  }

  return (
    <div
      data-bot-window-header=""
      data-bot-window-bot-id={claim?.botId}
      data-bot-window-host-id={claim?.hostId}
      className="flex shrink-0 items-center gap-2.5 px-2.5 pt-1.5 pb-2"
    >
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-worktree-sidebar-foreground/6 text-muted-foreground">
        <AppWindow className="size-4" aria-hidden />
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <span className="truncate text-[13px] font-semibold leading-5 text-worktree-sidebar-foreground">
          {claim ? t('sidebar.botWindow.loadingBot', 'Bot') : ''}
        </span>
        {claim ? (
          <span className="flex items-center gap-1.5 truncate text-2xs leading-4 text-muted-foreground">
            {down === 'connecting' ? (
              <>
                <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />
                {botHostDownText(t, down)}
              </>
            ) : down ? (
              <>
                <Unplug className="size-3 shrink-0" aria-hidden />
                {botHostDownText(t, down)}
              </>
            ) : (
              t('sidebar.botWindow.loading', 'Loading…')
            )}
          </span>
        ) : null}
      </div>
      {claim ? (
        <BotWindowActionsMenu bot={null} home={null} offline={down !== null} readOnly />
      ) : null}
    </div>
  )
})
