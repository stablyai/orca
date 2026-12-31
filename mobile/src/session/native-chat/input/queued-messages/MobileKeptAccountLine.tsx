import { Text, View } from 'react-native'
import { AlertCircle } from 'lucide-react-native'
import type { KeptChatAccount } from '../../../../../../src/shared/rpc-contract/accounts/account-rpc-results'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** What is wrong with the account a chat or terminal kept, and the one thing that fixes it. */
export function MobileKeptAccountLine({
  account,
  hostName,
  place,
  sending,
  signInSaved,
  onSend
}: {
  account: KeptChatAccount
  hostName: string | null
  place: 'chat' | 'terminal'
  sending: boolean
  signInSaved?: (id: string) => void
  onSend: () => void
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const removed = account.state === 'removed'
  const id = account.accountId
  const action = removed ? onSend : id && signInSaved ? () => signInSaved(id) : undefined
  const name = account.label ?? t('accounts.screen.default', 'System default')
  const text = removed
    ? t('chat.keptAccount.removed', 'Account removed')
    : hostName
      ? t('chat.keptAccount.signedOutOnHost', '{{account}} is signed out on {{host}}.', {
          account: name,
          host: hostName
        })
      : t('chat.keptAccount.signedOut', '{{account}} is signed out.', { account: name })
  return (
    <View
      testID="kept-account"
      style={[styles.line, place === 'terminal' && styles.besideTerminal]}
      accessibilityLiveRegion="polite"
    >
      <AlertCircle size={16} color={colors.statusAmberText} strokeWidth={2} style={styles.icon} />
      <View style={styles.words}>
        <Text style={styles.text}>{text}</Text>
        {action ? (
          <MobilePendingButton
            label={
              !removed
                ? t('chat.notice.signIn', 'Sign in')
                : place === 'chat'
                  ? t('chat.keptAccount.sendWith', 'Send with {{account}}', { account: name })
                  : t('chat.keptAccount.continueWith', 'Continue with {{account}}', {
                      account: name
                    })
            }
            // A long address wraps, so no language loses its verb.
            numberOfLines={0}
            style={styles.action}
            labelStyle={styles.actionLabel}
            spinnerColor={colors.skillToken}
            pending={sending}
            hitSlop={ACTION_HIT_SLOP}
            onPress={action}
          />
        ) : null}
      </View>
    </View>
  )
}

const ACTION_HIT_SLOP = { top: 4, bottom: 8 }

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingVertical: 10,
    paddingHorizontal: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.composerBorder
  },
  besideTerminal: { paddingHorizontal: spacing.lg },
  icon: { marginTop: 2 },
  words: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  text: { ...type.rowSubtitle, color: colors.textPrimary },
  action: { minHeight: 32, maxWidth: '100%', flexDirection: 'row', alignItems: 'center' },
  actionLabel: { ...type.rowSubtitle, fontWeight: '600', color: colors.skillToken }
}))
