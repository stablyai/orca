import { Columns2, Rows2 } from 'lucide-react'
import { PaneSplitButton } from '@/components/pane-header/PaneSplitButton'
import { useTranslate } from '@/i18n/use-translate'

export function TerminalPaneSplitButton({
  isActivePane,
  onSplit
}: {
  isActivePane: boolean
  onSplit: (direction: 'vertical' | 'horizontal') => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <PaneSplitButton
        icon={Columns2}
        label={t(
          'auto.components.terminal.pane.TerminalContextMenu.20e565d865',
          'Split Pane Right'
        )}
        shortcut="terminal.splitRight"
        tourTarget={isActivePane ? 'terminal-pane-split-target' : undefined}
        onSplit={() => onSplit('vertical')}
      />
      <PaneSplitButton
        icon={Rows2}
        label={t('auto.components.terminal.pane.TerminalContextMenu.98bccf4fa2', 'Split Pane Down')}
        shortcut="terminal.splitDown"
        onSplit={() => onSplit('horizontal')}
      />
    </>
  )
}
