import { Fragment, type ReactElement } from 'react'
import { Columns2, Rows2 } from 'lucide-react'
import type { KeybindingActionId } from '#shared/keybindings/types'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'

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
  tourTarget
}: {
  label: string
  icon: ReactElement
  binding?: KeybindingActionId
  run: () => void
  destructive?: boolean
  tourTarget?: string
}) {
  return (
    <PaneActionTooltip label={label} binding={binding}>
      <Button
        type="button"
        variant={destructive ? 'pane-title-close' : 'pane-title'}
        size="icon-xs"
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

export function PaneSplitButton({
  side,
  tourTarget,
  onSplitRight,
  onSplitDown
}: {
  side: PaneSplitSide
  tourTarget?: 'chat-pane-split-target' | 'terminal-pane-split-target'
  onSplitRight: () => void
  onSplitDown: () => void
}) {
  const t = useTranslate()
  const right = side === 'right'
  return (
    <PaneActionButton
      tourTarget={tourTarget}
      binding={right ? 'terminal.splitRight' : 'terminal.splitDown'}
      label={
        right
          ? t('auto.components.terminal.pane.TerminalContextMenu.20e565d865', 'Split Pane Right')
          : t('auto.components.terminal.pane.TerminalContextMenu.98bccf4fa2', 'Split Pane Down')
      }
      icon={<PaneSplitIcon side={side} />}
      run={right ? onSplitRight : onSplitDown}
    />
  )
}
