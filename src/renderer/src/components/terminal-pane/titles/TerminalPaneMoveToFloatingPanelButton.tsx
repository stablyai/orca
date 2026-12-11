import { PictureInPicture2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { floatingGroupIdOf } from '../../../../../shared/floating-tab-group'
import { canOfferWorktreeFloatingPanel } from '../../worktree-floating-panel/worktree-floating-panel-availability'
import { requestWorktreeFloatingPanelFocus } from '../../worktree-floating-panel/worktree-floating-panel-focus-request'

/** Sends a main-layout terminal tab back into its workspace's floating panel. */
export function TerminalPaneMoveToFloatingPanelButton({
  terminalTabId,
  worktreeId
}: {
  terminalTabId: string
  worktreeId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const unifiedTabId = useAppStore((state) => {
    if (!canOfferWorktreeFloatingPanel(state, worktreeId)) {
      return null
    }
    const floatingGroupId = floatingGroupIdOf(state.groupsByWorktree[worktreeId])
    const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
      (entry) => entry.contentType === 'terminal' && entry.entityId === terminalTabId
    )
    return tab && tab.groupId !== floatingGroupId ? tab.id : null
  })
  const moveToPanel = useAppStore((state) => state.moveTabToWorktreeFloatingPanel)
  if (!unifiedTabId) {
    return null
  }
  const label = t('components.terminalPane.moveTabToFloatingPanel', 'Move Tab to Floating Panel')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          onClick={(event) => {
            event.stopPropagation()
            requestWorktreeFloatingPanelFocus(worktreeId)
            moveToPanel(worktreeId, unifiedTabId)
          }}
        >
          <PictureInPicture2 className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
