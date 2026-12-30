import { Fragment } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'

export function PaneSplitButton({
  icon: Icon,
  label,
  shortcut,
  tourTarget,
  onSplit
}: {
  icon: LucideIcon
  label: string
  shortcut: 'terminal.splitRight' | 'terminal.splitDown'
  tourTarget?: string
  onSplit: () => void
}): React.JSX.Element {
  const shortcutCombos = useShortcutKeyComboDetails(shortcut)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="pane-title"
          size="icon-xs"
          aria-label={label}
          data-contextual-tour-target={tourTarget}
          onClick={(event) => {
            event.stopPropagation()
            onSplit()
          }}
        >
          <Icon className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        <span className="inline-flex items-center gap-1.5">
          <span>
            {label}
            {shortcutCombos.length > 0 ? ': ' : null}
          </span>
          {shortcutCombos.map((combo, index) => (
            <Fragment key={JSON.stringify([combo.keys, combo.doubleTap])}>
              {index > 0 ? <span>{', '}</span> : null}
              <ShortcutKeyCombo keys={combo.keys} doubleTap={combo.doubleTap} size="compact" />
            </Fragment>
          ))}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
