import type { ReactNode } from 'react'
import { View } from 'react-native'
import { tuiAgentDisplayName } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { MessageBox } from '../../../components/composer-input/MessageBox'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { MobileNativeChatStopButton } from '../../../session/native-chat/input/MobileNativeChatStopButton'
import {
  isMobileTerminalTabRunningAgent,
  resolveMobileTerminalTabOwnedAgentId
} from '../../../session/tabs/mobile-terminal-tab-agent'
import type { MobileSessionController } from '../../../session/use-mobile-session-controller'
import { useThemedStyles } from '../../../theme/themed-styles'
import { terminalDockStylesSheet } from '../accessory-keys/terminal-dock-styles'

const ESC = '\x1b'

// Message mode: a line written here goes to the terminal with Enter when Send is tapped.
export function TerminalMessageField({
  controller,
  actions,
  leading,
  status
}: {
  controller: MobileSessionController
  actions: ReactNode
  leading: ReactNode
  status: ReactNode
}) {
  const dockStyles = useThemedStyles(terminalDockStylesSheet)
  const t = useMobileTranslation()
  const {
    activeHandle,
    activeSessionTab,
    canCompose,
    canSend,
    terminalMessageMode,
    terminalDraft,
    setTerminalDraft,
    messageInputRef,
    handleSendTerminalMessage,
    handleAccessoryKey,
    dockKeys
  } = controller
  const draft = terminalDraft ?? ''
  const terminalTab = activeSessionTab?.type === 'terminal' ? activeSessionTab : null
  const runsAgent = terminalTab !== null && isMobileTerminalTabRunningAgent(terminalTab)
  const agentId =
    terminalTab && runsAgent ? resolveMobileTerminalTabOwnedAgentId(terminalTab) : null
  const agentName = agentId ? tuiAgentDisplayName(agentId) : null
  const showStop =
    runsAgent && terminalTab?.agentStatus?.state === 'working' && draft.trim().length === 0
  return (
    <MessageBox
      inputRef={messageInputRef}
      monospace={!runsAgent}
      style={dockStyles.composer}
      value={draft}
      onChangeText={(text) => {
        if (!activeHandle) {
          return
        }
        if (!dockKeys.interceptTypedCharacter(draft, text, messageInputRef)) {
          setTerminalDraft(activeHandle, text)
        }
      }}
      placeholder={
        runsAgent
          ? t('session.commandDock.messageAgentPlaceholder', 'Message {{agent}}', {
              agent: agentName ?? t('session.commandDock.theAgent', 'the agent')
            })
          : t('session.commandDock.writeCommandPlaceholder', 'Write a command, then send')
      }
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      smartInsertDelete={false}
      // Why: not autofill content, but keyboard must stay default so non-Latin IMEs remain selectable.
      autoComplete="off"
      keyboardType="default"
      // Composing is local, so an outage must not lock the field or drop typed text.
      editable={canCompose}
      tabIndex={terminalMessageMode ? 0 : -1}
      leading={leading}
      middle={<View style={dockStyles.composerStatus}>{status}</View>}
      trailing={
        <>
          {actions}
          {showStop ? (
            <MobileNativeChatStopButton
              held={false}
              onStop={() => void handleAccessoryKey({ bytes: ESC })}
            />
          ) : null}
        </>
      }
      onSend={showStop ? undefined : () => void handleSendTerminalMessage()}
      canSend={canSend && draft.trim().length > 0}
      sendAccessibilityLabel={t('session.commandDock.sendCommand', 'Send command')}
    />
  )
}
