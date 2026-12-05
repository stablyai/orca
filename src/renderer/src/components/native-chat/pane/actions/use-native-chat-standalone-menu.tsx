import { NativeChatCliForkMenuItems } from '../../../tab-bar/session-actions/NativeChatCliForkMenuItems'
import { AgentSessionContextCopyMenuItem } from '../../../terminal-pane/clipboard/AgentSessionContextCopyMenuItem'
import { useNativeChatQuickCommandsMenu } from './use-native-chat-quick-commands-menu'
import {
  useNativeChatSessionContextActions,
  type NativeChatSessionMenuSource
} from './use-native-chat-session-context-actions'

export function useNativeChatStandaloneMenu({
  pane,
  source,
  close,
  onInsertPrompt,
  insertPromptDisabled
}: {
  pane: { tabId: string; worktreeId: string; groupId: string } | undefined
  source: NativeChatSessionMenuSource | undefined
  close: () => void
  onInsertPrompt?: (prompt: string) => void
  insertPromptDisabled?: boolean
}) {
  const quickCommands = useNativeChatQuickCommandsMenu(
    pane,
    close,
    undefined,
    'submenu',
    onInsertPrompt,
    insertPromptDisabled
  )
  const context = useNativeChatSessionContextActions(source)
  return {
    quickCommands: quickCommands.menu,
    sessionItems:
      pane && source ? (
        <>
          {context.available ? (
            <AgentSessionContextCopyMenuItem disabled={context.pending} onSelect={context.onCopy} />
          ) : null}
          <NativeChatCliForkMenuItems
            tab={{ id: pane.tabId, worktreeId: pane.worktreeId }}
            nativeChat={{ sessionId: source.sessionId, agent: source.agent }}
            leadingSeparator={false}
            menuKind="dropdown"
            onComplete={close}
          />
        </>
      ) : null,
    dialogs: quickCommands.dialog
  }
}
