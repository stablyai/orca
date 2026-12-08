// The pieces every phone Google setup card shares: its frame, the receipt under an answer, the
// numbered notes, the line that points to the computer, and the answer call.
import { useState, type ReactNode } from 'react'
import { StyleSheet, type TextStyle } from 'react-native'
import { Laptop } from 'lucide-react-native'
import type { GoogleSetupBlocker } from '../../../../../../src/shared/google/google-setup-blocker'
import type {
  GoogleSetupCard,
  GoogleSetupRun
} from '../../../../../../src/shared/google/google-setup-run'
import { errorMessage } from '../../../../../../src/shared/errors/error-message'
import { MobileConnectorLogo } from '../../../../bots/MobileConnectorSourceIcon'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { Pressable, Text as Span, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { transcriptPressed, zoomedText } from '../messages/mobile-native-chat-message-styles'
import { MobileBotCardFrame, MobileBotCardMeta } from './MobileBotCardFrame'
import { answerMobileGoogleSetup } from './mobile-google-setup-store'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { ICON_STROKE } from '../../../../ui/icon'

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

/** Also the Composio setup cards' frame, as on the desktop; `avatar` replaces the Google mark. */
export function MobileGoogleSetupFrame({
  avatar,
  heading,
  trailing,
  trailingTone,
  title,
  titleLines,
  meta,
  fontScale,
  children
}: {
  avatar?: ReactNode
  heading: string
  trailing?: string | null
  /** `ask` when it waits on the owner. */
  trailingTone?: 'ask'
  title?: string
  titleLines?: number
  meta?: string | null
  fontScale: number
  children?: ReactNode
}): React.JSX.Element {
  return (
    <MobileBotCardFrame
      avatar={avatar ?? <MobileConnectorLogo source="google" />}
      heading={heading}
      trailing={
        trailing ? (
          <Text
            variant="caption"
            tone={trailingTone === 'ask' ? 'warning' : 'muted'}
            className="ml-auto"
            style={zoomedText('caption', fontScale)}
          >
            {trailing}
          </Text>
        ) : null
      }
      {...(title ? { title, titleLines } : {})}
      meta={
        meta ? (
          <MobileBotCardMeta fontScale={fontScale} lines={3}>
            {meta}
          </MobileBotCardMeta>
        ) : null
      }
      fontScale={fontScale}
    >
      {children}
    </MobileBotCardFrame>
  )
}

/** The line under an answered card, in place of a chat bubble: what was chosen, and Change. */
export function MobileGoogleSetupReceipt({
  text,
  onChange,
  fontScale
}: {
  text: string
  onChange?: () => void
  fontScale: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  return (
    <View className="flex-row items-center gap-2">
      <Text
        variant="caption"
        tone="muted"
        className="flex-1"
        style={zoomedText('caption', fontScale)}
      >
        {text}
      </Text>
      {onChange ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={12}
          onPress={onChange}
          style={({ pressed }) => pressed && transcriptPressed}
        >
          <Text variant="caption" weight="semibold" style={zoomedText('caption', fontScale)}>
            {t('chat.botCards.google.receipt.change', 'Change')}
          </Text>
        </Pressable>
      ) : null}
    </View>
  )
}

/** A line with its key words in <b>, as the computer's notes are written. */
function BoldMarked({ text, style }: { text: string; style: TextStyle | null }): React.JSX.Element {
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
    <Text variant="subhead" className="flex-1" style={style}>
      {pieces.map((piece) =>
        piece.bold ? (
          <Span key={piece.at} className="font-semibold">
            {piece.text}
          </Span>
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
  const zoom = zoomedText('subhead', fontScale)
  return (
    <View className="gap-2">
      {notes.map((note, index) => (
        <View key={note} className="flex-row gap-2">
          <Text variant="subhead" tone="muted" className="w-4 text-right" style={[TABULAR, zoom]}>
            {index + 1}
          </Text>
          <BoldMarked text={note} style={zoom} />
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
  const colors = useUiColors()
  return (
    // Across the card's width, under a hairline.
    <View
      className="-mx-3 flex-row items-center gap-2 border-separator px-3 pt-2"
      style={HAIRLINE_TOP}
    >
      <Laptop size={16} color={colors.mutedForeground} strokeWidth={ICON_STROKE} />
      <Text
        variant="caption"
        tone="muted"
        className="flex-1"
        style={zoomedText('caption', fontScale)}
      >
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
  return (
    <Text variant="caption" tone="muted" style={zoomedText('caption', fontScale)}>
      {text}
    </Text>
  )
}

export function MobileGoogleSetupError({
  text,
  fontScale
}: {
  text: string | null
  fontScale: number
}): React.JSX.Element | null {
  return text ? (
    <Text variant="caption" tone="danger" style={zoomedText('caption', fontScale)}>
      {text}
    </Text>
  ) : null
}

const TABULAR = { fontVariant: ['tabular-nums'] } as const
const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth } as const
