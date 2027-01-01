import { Files } from 'lucide-react'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { botGroupFaces } from '#shared/bots/groups/bot-group-face-layout'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { appStoreActions } from '@/store/actions'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { BotGroupFaces } from './BotGroupFaces'
import {
  getNextBotGroupFilesToggleAction,
  isBotGroupFilesPanelOpen
} from './bot-group-project-workspace'
import { resolveActiveBotGroupFilesWorktreeId } from './use-bot-group-linked-workspace'

const SIDEBAR_FILES_FIELDS = [
  'rightSidebarOpen',
  'rightSidebarEffectiveTab',
  'rightSidebarTab'
] as const

export function BotGroupChatHeader({
  group = null,
  members,
  title,
  showIdentity = true
}: {
  group?: BotGroup | null
  members: readonly Bot[]
  title: string
  /** Hide centered faces and title on the empty start screen while keeping header actions available. */
  showIdentity?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const explorerShortcut = useOptionalShortcutLabel('sidebar.explorer.toggle')
  const sidebarState = useAppStoreFields(
    SIDEBAR_FILES_FIELDS,
    useShallow((state) => ({
      rightSidebarOpen: state.rightSidebarOpen,
      rightSidebarEffectiveTab: state.rightSidebarEffectiveTab,
      rightSidebarTab: state.rightSidebarTab
    }))
  )
  const filesOpen = isBotGroupFilesPanelOpen(sidebarState)
  const filesLabel = filesOpen
    ? t('bots.groups.files.hideTooltip', 'Hide project files')
    : t('bots.groups.files.showTooltip', 'Show project files')
  const filesTooltip = explorerShortcut
    ? t('bots.groups.files.toggleWithShortcut', '{{label}} ({{shortcut}})', {
        label: filesLabel,
        shortcut: explorerShortcut
      })
    : filesLabel

  const handleToggleFiles = (): void => {
    if (getNextBotGroupFilesToggleAction(sidebarState) === 'close') {
      appStoreActions.setRightSidebarOpen(false)
    } else {
      const linkedWorktreeId = resolveActiveBotGroupFilesWorktreeId(group)
      appStoreActions.showRightSidebarFiles(
        linkedWorktreeId ? { worktreeId: linkedWorktreeId } : undefined
      )
    }
  }

  return (
    <header
      data-bot-group-header=""
      className="@container/bot-chat-header relative grid h-10 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5 px-2 [@container(height<15rem)]:h-8"
    >
      <div aria-hidden="true" />
      {showIdentity ? (
        <div className="flex min-w-0 items-center justify-center gap-1.5">
          {members.length ? (
            <BotGroupFaces
              faces={botGroupFaces(members, botRefKey)}
              slot={24}
              className="size-pane-card-header"
            />
          ) : null}
          <h2
            className="truncate text-[length:min(var(--text-sm),var(--chat-ui-size))] font-medium text-chat-foreground @max-[20rem]/bot-chat-header:text-xs"
            title={title}
          >
            {title}
          </h2>
        </div>
      ) : (
        <div aria-hidden="true" />
      )}
      <div className="flex items-center justify-end">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="muted-field-icon"
              size="icon-xs"
              data-bot-group-files-toggle=""
              aria-label={filesLabel}
              aria-pressed={filesOpen}
              onClick={handleToggleFiles}
              {...keepPaneFocusPressProps}
            >
              <Files className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {filesTooltip}
          </TooltipContent>
        </Tooltip>
      </div>
    </header>
  )
}
