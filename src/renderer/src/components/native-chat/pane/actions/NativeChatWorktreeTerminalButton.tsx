import { PictureInPicture2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { floatingGroupIdOf } from '../../../../../../shared/floating-tab-group'
import { canOfferWorktreeFloatingPanel } from '@/components/worktree-floating-panel/worktree-floating-panel-availability'
import { requestWorktreeFloatingPanelFocus } from '@/components/worktree-floating-panel/worktree-floating-panel-focus-request'

/** Opens or hides the workspace's floating panel from the chat pane header. */
export function NativeChatWorktreeTerminalButton({
  worktreeId
}: {
  worktreeId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const hasFloatingGroup = useAppStore(
    (state) => floatingGroupIdOf(state.groupsByWorktree[worktreeId]) !== null
  )
  const panelOpen = useAppStore(
    (state) => state.worktreeFloatingPanelOpenByWorktree[worktreeId] === true
  )
  const offered = useAppStore((state) => canOfferWorktreeFloatingPanel(state, worktreeId))
  const toggle = useAppStore((state) => state.toggleWorktreeFloatingPanel)
  const shortcutLabel = useOptionalShortcutLabel('worktreeFloatingPanel.toggle')
  if (!offered && !hasFloatingGroup) {
    return null
  }
  // The stored open flag can outlive the group; only a live group makes the panel shown.
  const active = panelOpen && hasFloatingGroup
  const label = t('components.native-chat.toggleWorkspaceTerminal', 'Toggle workspace terminal')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          aria-pressed={active}
          data-worktree-floating-panel-toggle={worktreeId}
          onClick={(event) => {
            event.stopPropagation()
            requestWorktreeFloatingPanelFocus(worktreeId)
            toggle(worktreeId)
          }}
        >
          <PictureInPicture2 className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {shortcutLabel ? `${label} (${shortcutLabel})` : label}
      </TooltipContent>
    </Tooltip>
  )
}
