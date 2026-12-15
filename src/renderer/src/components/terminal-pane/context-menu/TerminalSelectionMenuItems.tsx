import { Quote, Workflow } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { AddToChatSubmenu } from '../../native-chat/selection-quotes/AddToChatMenu'
import type { TerminalMenuSelection } from '../clipboard/terminal-pane-menu-copy-actions'
import { terminalMermaidSource } from './terminal-mermaid-source'

export function TerminalSelectionMenuItems({
  selection,
  isNativeChatView,
  onPreview
}: {
  selection: TerminalMenuSelection | null
  isNativeChatView: boolean
  onPreview: (source: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const mermaid = selection && !isNativeChatView ? terminalMermaidSource(selection.text) : null
  return (
    <>
      {mermaid && (
        <DropdownMenuItem onSelect={() => onPreview(mermaid)}>
          <Workflow />
          {t('components.terminalPane.TerminalContextMenu.renderMermaid', 'Render Mermaid diagram')}
        </DropdownMenuItem>
      )}
      {selection ? (
        <AddToChatSubmenu
          worktreeId={selection.worktreeId}
          quote={selection.quote}
          launchSource="terminal_context_menu"
        />
      ) : (
        <DropdownMenuItem disabled>
          <Quote />
          {t('components.native-chat.addSelectionToChat', 'Add to chat')}
        </DropdownMenuItem>
      )}
    </>
  )
}
