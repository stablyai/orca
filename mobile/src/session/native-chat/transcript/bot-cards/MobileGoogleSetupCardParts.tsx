// The pieces every phone Google setup card shares: its frame, the numbered notes, the line that
// points to the computer, and the answer call.
import { useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import { CircleCheck, Laptop } from 'lucide-react-native'
import type { GoogleSetupBlocker } from '../../../../../../src/shared/google/google-setup-blocker'
import type {
  GoogleSetupCard,
  GoogleSetupRun
} from '../../../../../../src/shared/google/google-setup-run'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'
import { MobileConnectorLogo } from '../../../../bots/MobileConnectorSourceIcon'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { scaledType } from '../messages/mobile-native-chat-message-styles'
import {
  BOT_CARD_GLYPH_SIZE,
  MobileBotCardCapsule,
  MobileBotCardFrame,
  MobileBotCardWhy
} from './MobileBotCardFrame'
import { MobileBotCardBlocker } from './MobileBotCardParts'
import { answerMobileGoogleSetup } from './mobile-google-setup-store'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** What a setup card acts on: the chat's host, the bot, and its run as last read. */
export type MobileGoogleSetupScope = {
  client: RpcClient | null
  hostKey: string
  botId: string
  botName: string
  run: GoogleSetupRun
  blocker: GoogleSetupBlocker | null
  fontScale: number
}

/** Records an answer, with the card's busy state and the host's refusal to show. A choice card
 *  reopened with Change folds back once its new answer lands. */
export function useMobileGoogleSetupAnswer(scope: MobileGoogleSetupScope): {
  busy: boolean
  error: string | null
  reopened: boolean
  reopen: () => void
  answer: (card: GoogleSetupCard, values: string[]) => Promise<void>
  run: (work: () => Promise<void>) => Promise<boolean>
} {
  const [busy, setBusy] = useState(false)
  const [reopened, setReopened] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (work: () => Promise<void>): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await work()
      return true
    } catch (caught) {
      setError(errorMessage(caught))
      return false
    } finally {
      setBusy(false)
    }
  }
  const { client, hostKey, botId } = scope
  const answer = async (card: GoogleSetupCard, values: string[]): Promise<void> => {
    const ok = await run(async () => {
      if (client) {
        await answerMobileGoogleSetup(client, hostKey, botId, card, values)
      }
    })
    if (ok) {
      setReopened(false)
    }
  }
  return { busy, error, reopened, reopen: () => setReopened(true), answer, run }
}

type OlderFrameProps = {
  avatar?: ReactNode
  heading?: string
  trailing?: string | null
  meta?: string | null
}

/** The older receipt line, as a capsule; tapping it is Change. */
export function MobileGoogleSetupReceipt({
  text,
  onChange,
  fontScale
}: {
  text: string
  onChange?: () => void
  fontScale: number
}): React.JSX.Element {
  return (
    <MobileBotCardCapsule
      icon={CircleCheck}
      label={text.replace(/^✓\s*/, '')}
      {...(onChange ? { onPress: onChange } : {})}
      fontScale={fontScale}
    />
  )
}

/** Also the Composio setup cards' frame, as on the desktop; `tile` replaces the Google mark. */
export function MobileGoogleSetupFrame({
  tile,
  title,
  titleLines,
  why,
  step,
  footer,
  fontScale,
  children,
  ...older
}: {
  tile?: ReactNode
  title?: string
  titleLines?: number
  why?: string | null
  step?: string | null
  footer?: ReactNode
  fontScale: number
  children?: ReactNode
} & OlderFrameProps): React.JSX.Element {
  // The Composio cards still pass the older kicker and meta until they move to the frame.
  why = why ?? older.meta ?? (title ? older.heading : null)
  step = step ?? older.trailing
  return (
    <MobileBotCardFrame
      tile={
        tile ??
        older.avatar ?? <MobileConnectorLogo source="google" size={BOT_CARD_GLYPH_SIZE + 2} />
      }
      title={title ?? older.heading ?? ''}
      {...(titleLines ? { titleLines } : {})}
      why={
        why ? (
          <MobileBotCardWhy fontScale={fontScale} lines={3}>
            {why}
          </MobileBotCardWhy>
        ) : null
      }
      step={step ?? null}
      footer={footer}
      fontScale={fontScale}
    >
      {children}
    </MobileBotCardFrame>
  )
}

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
          <Text style={[styles.noteNumber, scaledType(typography.bodySize, fontScale)]}>
            {index + 1}
          </Text>
          <BoldMarked
            text={note}
            style={[styles.noteText, scaledType(typography.bodySize, fontScale)]}
          />
        </View>
      ))}
    </View>
  )
}

/** The one line that says this part happens on the computer. */
export function MobileGoogleSetupOnComputer({
  text,
  fontScale
}: {
  text: string
  fontScale: number
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.onComputer}>
      <Laptop size={14} color={colors.textMuted} />
      <Text style={[styles.onComputerText, scaledType(typography.metaSize, fontScale)]}>
        {text}
      </Text>
    </View>
  )
}

export function MobileGoogleSetupMuted({
  text,
  fontScale
}: {
  text: string
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return <Text style={[styles.muted, scaledType(typography.metaSize, fontScale, 4)]}>{text}</Text>
}

export function MobileGoogleSetupError({
  text,
  fontScale
}: {
  text: string | null
  fontScale: number
}): React.JSX.Element | null {
  return text ? <MobileBotCardBlocker tone="red" text={text} fontScale={fontScale} /> : null
}

const stylesSheet = themedStyleSheet((colors) => ({
  muted: { color: colors.textMuted },
  bold: { fontWeight: '600' },
  notes: { gap: 6 },
  note: { flexDirection: 'row', gap: spacing.sm },
  noteNumber: {
    width: 14,
    textAlign: 'right',
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  noteText: { flex: 1, color: colors.textPrimary },
  onComputer: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  onComputerText: { flex: 1, color: colors.textSecondary }
}))
