import { createContext, Fragment, useContext, type ReactElement } from 'react'
import { Columns2, Rows2 } from 'lucide-react'
import type { KeybindingActionId } from '#shared/keybindings/types'
import type { PaneHeaderAction } from './PaneHeaderButtons'
import type { Translate } from '@/i18n/use-translate'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  useOptionalShortcutLabel,
  useShortcutKeyComboDetails
} from '@/lib/keyboard/useShortcutLabel'

function PaneShortcuts({ binding }: { binding: KeybindingActionId }) {
  const shortcuts = useShortcutKeyComboDetails(binding)
  return shortcuts.map((shortcut, index) => (
    <Fragment key={JSON.stringify([shortcut.keys, shortcut.doubleTap])}>
      {index > 0 ? ', ' : null}
      <ShortcutKeyCombo {...shortcut} size="compact" />
    </Fragment>
  ))
}

export function PaneActionTooltip({
  label,
  binding,
  children
}: {
  label: string
  binding?: KeybindingActionId
  children: ReactElement
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        <span className="inline-flex items-center gap-1.5">
          {label}
          {binding && <PaneShortcuts binding={binding} />}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

export function PaneActionButton({
  label,
  icon,
  binding,
  run,
  destructive = false,
  tourTarget,
  disabled
}: PaneControl & { destructive?: boolean }) {
  return (
    <PaneActionTooltip label={label} binding={binding}>
      <Button
        type="button"
        variant={destructive ? 'pane-title-close' : 'pane-title'}
        size="icon-xs"
        disabled={disabled}
        data-contextual-tour-target={tourTarget}
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation()
          run()
        }}
      >
        {icon}
      </Button>
    </PaneActionTooltip>
  )
}

export type PaneSplitSide = 'right' | 'bottom'

export function PaneSplitIcon({ side }: { side: PaneSplitSide }) {
  return side === 'right' ? <Columns2 /> : <Rows2 />
}

export type PaneMenuFocus = 'preserve' | (() => void)

export type PaneControl = {
  label: string
  icon: ReactElement
  binding?: KeybindingActionId
  run: () => void
  tourTarget?: string
  disabled?: boolean
  focusAfterMenu?: PaneMenuFocus
}

function PaneMenuShortcut({ binding }: { binding: KeybindingActionId }) {
  const shortcut = useOptionalShortcutLabel(binding)
  return shortcut ? <DropdownMenuShortcut>{shortcut}</DropdownMenuShortcut> : null
}

export const PaneMenuFocusContext = createContext<((focus: PaneMenuFocus) => void) | null>(null)

export function PaneControlItem({
  label,
  icon,
  binding,
  run,
  disabled,
  focusAfterMenu
}: PaneControl) {
  const restoreOnClose = useContext(PaneMenuFocusContext)
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={() => {
        if (focusAfterMenu) {
          restoreOnClose?.(focusAfterMenu)
        }
        run()
      }}
    >
      {icon}
      {label}
      {binding && <PaneMenuShortcut binding={binding} />}
    </DropdownMenuItem>
  )
}

export function paneControl(id: PaneHeaderAction['id'], control: PaneControl): PaneHeaderAction {
  return {
    id,
    label: control.label,
    icon: control.icon,
    render: (menu) => (menu ? <PaneControlItem {...control} /> : <PaneActionButton {...control} />)
  }
}

export function paneSplitAction(
  t: Translate,
  side: PaneSplitSide,
  onSplitRight: () => void,
  onSplitDown: () => void,
  tourTarget?: string,
  focusAfterMenu: PaneMenuFocus = 'preserve'
): PaneHeaderAction {
  const right = side === 'right'
  return paneControl('split', {
    focusAfterMenu,
    tourTarget,
    binding: right ? 'terminal.splitRight' : 'terminal.splitDown',
    label: right
      ? t('auto.components.terminal.pane.TerminalContextMenu.20e565d865', 'Split Pane Right')
      : t('auto.components.terminal.pane.TerminalContextMenu.98bccf4fa2', 'Split Pane Down'),
    icon: <PaneSplitIcon side={side} />,
    run: right ? onSplitRight : onSplitDown
  })
}
