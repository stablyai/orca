// Callback sign-in address paste box for the `/mcp` tray.
import { useState } from 'react'
import { Text, View } from 'react-native'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpSignIn
} from '../../../../../src/shared/agent-session/options/protocol/agent-session-mcp'
import { TextField } from '../../../components/composer-input/TextField'
import { composerInputStylesSheet } from '../../../components/composer-input/composer-input-styles'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useThemedStyles } from '../../../theme/themed-styles'
import { McpButton } from './mobile-native-chat-mcp-button'
import { mcpPanelStylesSheet as stylesSheet } from './mobile-native-chat-mcp-panel-styles'

type McpAction = Exclude<AgentSessionMcpOperation, { action: 'status' }>

// The phone never runs the agent, so a callback sign-in always finishes by pasting the address.
export function MobileNativeChatMcpPasteBox({
  signIn,
  copying,
  pending,
  busy,
  run,
  t
}: {
  signIn: AgentSessionMcpSignIn
  copying: boolean
  pending: McpAction | null
  busy: boolean
  run: (operation: McpAction) => void
  t: Translate
}) {
  const styles = useThemedStyles(stylesSheet)
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const [address, setAddress] = useState('')
  const callbackUrl = address.trim()
  const finish = (): void => {
    if (callbackUrl) {
      run({ action: 'finishSignIn', server: signIn.server, callbackUrl })
    }
  }
  return (
    <View style={styles.pasteBox}>
      <Text style={styles.pasteHint}>
        {copying
          ? t(
              'chat.mcp.pasteHintCopyLink',
              "The browser couldn't open automatically. Tap Copy link, open it in your browser, then paste the final address back here."
            )
          : t(
              'chat.mcp.pasteHint',
              "When the browser lands on a page that won't load, copy its address and paste it here."
            )}
      </Text>
      <View style={styles.pasteRow}>
        <TextField
          style={[composerInputStyles.filledField, styles.pasteField]}
          value={address}
          onChangeText={setAddress}
          placeholder={t('chat.mcp.pastePlaceholder', 'Paste address')}
          accessibilityLabel={t('chat.mcp.pasteLabel', 'Sign-in page address')}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="done"
          onSubmitEditing={finish}
        />
        <McpButton
          label={t('chat.mcp.finish', 'Finish')}
          tone="primary"
          tall
          busy={pending?.action === 'finishSignIn'}
          disabled={busy || !callbackUrl}
          onPress={finish}
        />
      </View>
    </View>
  )
}
