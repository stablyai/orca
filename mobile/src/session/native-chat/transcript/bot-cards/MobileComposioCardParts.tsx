// The pieces the phone's Composio setup cards share: what they act on, the host call with its busy
// state, and the quiet disclosure link inside a card.
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import type { ComposioSetupCardRef } from '#shared/composio/composio-setup-card'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { hostRpcErrorText } from '../../../../transport/rpc/rpc-refusal-message'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { CHAT_CARD_INSET, chatCardTextType } from '../kit/mobile-native-chat-card-layout'
import { TRANSCRIPT_CHEVRON_SIZE } from '../messages/mobile-native-chat-message-styles'
import type { MobileComposio } from './mobile-composio-store'

/** What a Composio card acts on: the chat's host, the bot, and its Composio as last read. */
export type MobileComposioScope = {
  client: RpcClient
  hostKey: string
  card: ComposioSetupCardRef
  botName: string
  view: MobileComposio
  fontScale: number
}

/** Runs one host call with the card's busy state and the host's refusal to show. */
export function useComposioCall(): {
  busy: boolean
  error: string | null
  setError: (error: string | null) => void
  run: (work: () => Promise<void>) => Promise<boolean>
} {
  const t = useMobileTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await work()
      return true
    } catch (caught) {
      setError(hostRpcErrorText(caught, t))
      return false
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, run }
}

const LINK_HIT_SLOP = { top: 10, bottom: 10, left: 8, right: 12 } as const

/** A quiet secondary action link inside a Composio card, so options aren't hidden behind its heading. */
export function MobileComposioCardLink({
  label,
  hint,
  onPress,
  fontScale
}: {
  label: string
  hint?: string
  onPress: () => void
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View style={styles.linkRow}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={hint}
        hitSlop={LINK_HIT_SLOP}
        onPress={onPress}
        style={({ pressed }) => [styles.link, pressed && pressedStyle]}
      >
        <Text style={[styles.linkText, chatCardTextType(fontScale)]}>{label}</Text>
        <ChevronRight
          size={TRANSCRIPT_CHEVRON_SIZE * fontScale}
          strokeWidth={2}
          color={colors.textMuted}
        />
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  linkRow: {
    marginTop: spacing.sm,
    paddingHorizontal: CHAT_CARD_INSET,
    alignItems: 'flex-start'
  },
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xxs,
    maxWidth: '100%',
    paddingVertical: spacing.xxs
  },
  linkText: { flexShrink: 1, color: colors.textMuted }
}))
