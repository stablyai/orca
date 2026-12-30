import { Columns2, Rows2 } from 'lucide-react'
import { PaneSplitButton } from '@/components/pane-header/PaneSplitButton'
import { useTranslate } from '@/i18n/use-translate'

export function NativeChatPaneSplitButton({
  focused,
  onSplitRight,
  onSplitDown
}: {
  focused: boolean
  onSplitRight: () => void
  onSplitDown: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <PaneSplitButton
        icon={Columns2}
        label={t('components.native-chat.splitRight', 'Split Right')}
        shortcut="terminal.splitRight"
        tourTarget={focused ? 'chat-pane-split-target' : undefined}
        onSplit={onSplitRight}
      />
      <PaneSplitButton
        icon={Rows2}
        label={t('components.native-chat.splitDown', 'Split Down')}
        shortcut="terminal.splitDown"
        onSplit={onSplitDown}
      />
    </>
  )
}
