import { useTranslate } from '@/i18n/use-translate'
import { PaneActionTooltip } from './PaneActionButton'
import { PaneExpansionIcon } from './PaneExpansionIcon'

export function PaneRestoreButton({
  className,
  disabled,
  onRestore
}: {
  className: string
  disabled?: boolean
  onRestore: () => void
}) {
  const t = useTranslate()
  const label = t('auto.components.tab.bar.SortableTab.fdb2691425', 'Collapse pane')
  return (
    <PaneActionTooltip label={label} binding="terminal.expandPane">
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        className={className}
        onKeyDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerMove={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          onRestore()
        }}
      >
        <PaneExpansionIcon expanded />
      </button>
    </PaneActionTooltip>
  )
}
