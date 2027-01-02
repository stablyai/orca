import { GitBranchPlus, Plus, SquarePen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { formatOptionalPrimaryShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  showsThreadListOnly,
  startsNewWorkspaceByDefault
} from '#shared/settings/unified-sidebar-view'
import { openWorkspaceCreationComposerWithTourHandoff } from '../../contextual-tours/workspace-creation-tour-handoff'

/** The compose button beside Search: straight to the composer, which also starts bot chats and adds projects and hosts. */
export function UnifiedNewButton({
  inHeading = false
}: {
  /** The plus on the list's own heading; the product tour points at the one beside Search. */
  inHeading?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const keybindings = useAppStoreKey('keybindings')
  const shortcut = formatOptionalPrimaryShortcutLabel('workspace.create', keybindings)
  const threadListOnly = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && showsThreadListOnly(settings)
  )
  const defaultStartsWorkspace = useAppStoreKey(
    'settings',
    (settings) => !isSecondaryAppWindow() && startsNewWorkspaceByDefault(settings)
  )
  const HeadingIcon = threadListOnly ? Plus : GitBranchPlus
  const startsWorkspace = inHeading ? !threadListOnly : defaultStartsWorkspace
  // Only advertise Cmd+N when this button's default matches what Cmd+N opens.
  const showShortcut = startsWorkspace === defaultStartsWorkspace
  const label = !inHeading
    ? t('common.new', 'New')
    : threadListOnly
      ? t('threads.newChat', 'New chat')
      : t('auto.components.sidebar.SidebarHeader.92154beb7e', 'New workspace')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          type="button"
          aria-label={label}
          data-workspace-board-preserve-open=""
          data-contextual-tour-target={inHeading ? undefined : 'workspace-create-control'}
          {...keepPaneFocusPressProps}
          onClick={() =>
            openWorkspaceCreationComposerWithTourHandoff(
              startsWorkspace
                ? { startsWorkspace: true, ...(!inHeading ? { reopenAnyDraft: true } : {}) }
                : undefined
            )
          }
        >
          {inHeading ? (
            <HeadingIcon className="size-3.5" />
          ) : (
            <SquarePen className="size-3.5" strokeWidth={1.75} />
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
        {showShortcut && shortcut ? (
          <span className="ml-1.5 text-background/60">{shortcut}</span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  )
}
