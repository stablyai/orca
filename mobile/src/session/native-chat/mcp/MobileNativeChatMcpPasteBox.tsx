// Callback sign-in address paste box for the `/mcp` tray.
import { useState } from 'react'
import type {
  AgentSessionMcpOperation,
  AgentSessionMcpSignIn
} from '../../../../../src/shared/agent-session/options/protocol/agent-session-mcp'
import type { Translate } from '../../../i18n/mobile-i18n'
import { Text } from '../../../ui/components/Text'
import { TextField } from '../../../ui/components/TextField'
import { View } from '../../../ui/primitives'
import { McpButton } from './mobile-native-chat-mcp-button'
import { MCP_CLASS } from './mobile-native-chat-mcp-panel-styles'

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
  const [address, setAddress] = useState('')
  const callbackUrl = address.trim()
  const finish = (): void => {
    if (callbackUrl) {
      run({ action: 'finishSignIn', server: signIn.server, callbackUrl })
    }
  }
  return (
    <View className={MCP_CLASS.pasteBox}>
      <Text variant="caption" tone="muted">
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
      <View className="flex-row items-end gap-2">
        <TextField
          className="flex-1"
          label={t('chat.mcp.pasteLabel', 'Sign-in page address')}
          value={address}
          onChangeText={setAddress}
          placeholder={t('chat.mcp.pastePlaceholder', 'Paste address')}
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
