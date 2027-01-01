// The pieces the phone's setup cards share: Google's mark, numbered notes and the answer call.
import { useState } from 'react'
import { Text, View } from 'react-native'
import type { BotGoogleAccess } from '#shared/google/google-bot-accounts'
import type { GoogleSetupBlocker } from '#shared/google/google-setup-blocker'
import type { GoogleSetupCard, GoogleSetupRun } from '#shared/google/google-setup-run'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { hostRpcErrorText } from '../../../../transport/rpc/rpc-refusal-message'
import { MobileConnectorLogo } from '../../../../bots/connectors/MobileConnectorSourceIcon'
import { spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { CHAT_CARD_INSET, chatCardLabelType } from '../kit/mobile-native-chat-card-layout'
import { NOTIFICATION_MARK } from '../kit/MobileNativeChatNotificationRow'
import { answerMobileGoogleSetup } from './mobile-google-setup-store'

/** What a setup card acts on: the chat's host, the bot, and its run as last read. */
export type MobileGoogleSetupScope = {
  client: RpcClient | null
  hostKey: string
  botId: string
  botName: string
  /** Which of the host's Google accounts the bot may use. */
  access: BotGoogleAccess
  run: GoogleSetupRun
  blocker: GoogleSetupBlocker | null
  fontScale: number
}

/** Records an answer, with the card's busy state and the host's refusal to show. */
export function useMobileGoogleSetupAnswer(scope: MobileGoogleSetupScope): {
  busy: boolean
  error: string | null
  /** Resolves whether the host took it. */
  answer: (card: GoogleSetupCard, values: string[]) => Promise<boolean>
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
  const { client, hostKey, botId } = scope
  const answer = (card: GoogleSetupCard, values: string[]): Promise<boolean> =>
    run(async () => {
      if (client) {
        await answerMobileGoogleSetup(client, hostKey, botId, card, values, scope.run)
      }
    })
  return { busy, error, answer, run }
}

export const GOOGLE_LINE_MARK = <MobileConnectorLogo source="google" size={NOTIFICATION_MARK} />

/** A line with its key words in <b>, as the computer's notes are written. */
function BoldMarked({ text, style }: { text: string; style: object[] }): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  // Split on the tags, so every odd piece sat between <b> and </b>; a rising start keys each.
  const pieces = text
    .split(/<\/?b>/)
    .reduce<{ text: string; bold: boolean; at: number }[]>((all, piece, index) => {
      const last = all.at(-1)
      all.push({
        text: piece,
        bold: index % 2 === 1,
        at: last ? last.at + last.text.length + 3 : 0
      })
      return all
    }, [])
  return (
    <Text style={style}>
      {pieces.map((piece) =>
        piece.bold ? (
          <Text key={piece.at} style={styles.bold}>
            {piece.text}
          </Text>
        ) : (
          piece.text
        )
      )}
    </Text>
  )
}

/** What to do on a step, one numbered line each. */
export function MobileGoogleSetupNotes({
  notes,
  fontScale
}: {
  notes: readonly string[]
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.notes}>
      {notes.map((note, index) => (
        <View key={note} style={styles.note}>
          <Text style={[styles.noteNumber, chatCardLabelType(fontScale), styles.plain]}>
            {index + 1}
          </Text>
          <BoldMarked
            text={note}
            style={[styles.noteText, chatCardLabelType(fontScale), styles.plain]}
          />
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bold: { fontWeight: '600', color: colors.textPrimary },
  plain: { fontWeight: '400' },
  notes: { gap: spacing.xsm, marginTop: spacing.md, paddingHorizontal: CHAT_CARD_INSET },
  note: { flexDirection: 'row', gap: spacing.sm },
  noteNumber: { minWidth: 12, color: colors.textMuted, fontVariant: ['tabular-nums'] },
  noteText: { flex: 1, color: colors.textSecondary }
}))
