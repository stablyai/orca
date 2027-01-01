// Something waits on you: what it is, one line about it, one button, and a ✕ for not now. Closed, it is
// one line that opens again; answered, the card gives way to what the answer left.
import { useContext, useEffect, useRef, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { AlertCircle, AlertTriangle, Clock, X } from 'lucide-react-native'
import { ReadFirst } from '../../../../components/bottom-drawer/ReadFirst'
import { useReadBeforePress } from '../../../../components/bottom-drawer/second-tap-guard'
import { ALIKE_TAP_MS } from '../../../../components/motion/sheet-motion-values'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { MobileNativeChatImageRowContext } from '../message-actions/mobile-native-chat-row-overlays'
import {
  MobileNativeChatDisclosureContext,
  useMobileNativeChatDisclosure
} from '../viewport/mobile-native-chat-disclosure-store'
import { chatMetaType } from '../messages/mobile-native-chat-message-styles'
import {
  CHAT_CARD_BUTTON,
  CHAT_CARD_ICON,
  CHAT_CARD_INSET,
  chatCardQuestionType,
  chatCardSurface,
  chatCardTextType,
  chatCardTitleType
} from './mobile-native-chat-card-layout'
import {
  MobileNativeChatCardButton,
  type MobileNativeChatCardAction
} from './MobileNativeChatCardButton'
import { MobileNativeChatMorph } from './MobileNativeChatMorph'
import {
  MobileNativeChatNotificationRow,
  NOTIFICATION_MARK
} from './MobileNativeChatNotificationRow'
import {
  mobileNativeChatCardKey,
  useMobileNativeChatNewestCard
} from './mobile-native-chat-open-cards'

type MobileNativeChatCardMaybeAction = MobileNativeChatCardAction | null | undefined | false

/** Why the card is stuck, or why the last press was refused, in place of its line (unless `keepText`). */
export type MobileNativeChatCardProblem = {
  tone: 'red' | 'amber'
  text: ReactNode
  /** Keeps the card's `text` line visible and announced above the problem instead of replacing it. */
  keepText?: boolean
}

type MobileNativeChatCardLater = {
  /** What its line says once closed: "Slack saved for later". */
  label: string
  /** At NOTIFICATION_MARK size; none draws a clock. */
  icon?: ReactNode
  /** Closed before, on any device. */
  closed?: boolean
  /** Tells the host, for a card it keeps the answer of. */
  onClose?: () => void
  /** False when closing goes back to what was there, so no line is left. */
  folds?: boolean
  disabled?: boolean
}

export type MobileNativeChatCardProps = {
  /** Names the card where its row draws several. */
  id?: string
  /** What it asks now, for a card that moves on to ask something else. */
  step?: string
  /** A logo, a face or a glyph at CHAT_CARD_ICON size. */
  icon?: ReactNode
  title: string
  /** The title is a question, read as words rather than a heading. */
  question?: boolean
  /** One short line about it. */
  text?: string | null
  problem?: MobileNativeChatCardProblem | null
  /** Not now, for a card that can wait; null where there is nothing to put off. */
  later: MobileNativeChatCardLater | null
  /** A tap on its words: more options, the full story. */
  onOpen?: () => void
  onOpenHint?: string
  /** The main one first. */
  actions?: readonly MobileNativeChatCardMaybeAction[]
  /** Which buttons it takes is still being read: their line is kept for them. */
  actionsUnread?: boolean
  /** No button is what the card waits for. */
  quiet?: boolean
  /** What answering it left, in the card's place. */
  settled?: ReactNode
  /** It was settled before this phone read it, so nothing moves. */
  cut?: boolean
  fontScale: number
  testID?: string
  children?: ReactNode
}

const NO_ACTIONS: readonly MobileNativeChatCardMaybeAction[] = []

export function MobileNativeChatCard(props: MobileNativeChatCardProps): React.JSX.Element {
  const {
    id = 'card',
    step = '',
    later,
    problem,
    settled,
    actions = NO_ACTIONS,
    quiet = false
  } = props
  const row = useContext(MobileNativeChatImageRowContext)
  const key = row ? mobileNativeChatCardKey(row, `${id}:${step}`) : undefined
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [open, setOpen] = useMobileNativeChatDisclosure(key, later?.closed !== true)
  const shown = actions.filter((action): action is MobileNativeChatCardAction => Boolean(action))
  // The problem the card had when a close was sent to the host; a new one is the host refusing it.
  const closing = useRef<{ problem: ReactNode } | null>(null)
  const why = problem?.text
  useEffect(() => {
    if (closing.current === null || closing.current.problem === why) {
      return
    }
    closing.current = why === undefined ? { problem: undefined } : null
    if (why !== undefined) {
      setOpen(true)
    }
  }, [why, setOpen])
  const face =
    settled != null && settled !== false
      ? 'settled'
      : later && later.folds !== false && !open
        ? 'later'
        : ('card' as const)
  const cards = useContext(MobileNativeChatDisclosureContext)?.cards
  const newest = useMobileNativeChatNewestCard(
    cards,
    key,
    face === 'card' && !quiet && shown.length > 0
  )
  const drawn =
    face === 'settled' ? (
      settled
    ) : face === 'later' && later ? (
      <MobileNativeChatNotificationRow
        leading={
          later.icon ?? <Clock size={NOTIFICATION_MARK} strokeWidth={2} color={colors.textMuted} />
        }
        title={later.label}
        dimmed
        action={{ label: t('common.open', 'Open'), onPress: () => setOpen(true) }}
        fontScale={props.fontScale}
        testID={props.testID}
      />
    ) : (
      <CardFace
        {...props}
        actions={shown}
        filled={newest}
        onClose={
          later
            ? () => {
                if (later.folds !== false) {
                  setOpen(false)
                }
                if (later.onClose) {
                  closing.current = { problem: why }
                  later.onClose()
                }
              }
            : null
        }
      />
    )
  return (
    <MobileNativeChatMorph
      face={face === 'card' ? `card:${step}` : face}
      cut={props.cut === true && face === 'settled'}
    >
      {drawn}
    </MobileNativeChatMorph>
  )
}

/** A quiet line under a card's words, or on a sheet. */
export function MobileNativeChatCardNote({
  children,
  fontScale
}: {
  children: ReactNode
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return <Text style={[styles.note, chatMetaType(fontScale)]}>{children}</Text>
}

/** What a card that was put off says, for a thing with a name. */
export function mobileNativeChatSavedForLater(t: Translate, what: string): string {
  return t('chat.card.savedForLater', '{{what}} saved for later', { what })
}

function CardFace({
  icon,
  step,
  title,
  question = false,
  text,
  problem,
  later,
  onOpen,
  onOpenHint,
  actions,
  actionsUnread = false,
  quiet,
  filled,
  onClose,
  fontScale,
  testID,
  children
}: Omit<MobileNativeChatCardProps, 'actions'> & {
  actions: readonly MobileNativeChatCardAction[]
  filled: boolean
  onClose: (() => void) | null
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const showText = Boolean(text) && (!problem || problem.keepText === true)
  const words = (
    <>
      <Text
        style={[
          styles.title,
          question ? chatCardQuestionType(fontScale) : chatCardTitleType(fontScale)
        ]}
      >
        {title}
      </Text>
      {showText ? <Text style={[styles.text, chatCardTextType(fontScale)]}>{text}</Text> : null}
    </>
  )
  return (
    <View style={styles.card} testID={testID}>
      <View style={[styles.head, !onClose && styles.headAlone]}>
        {icon ? (
          <View style={[styles.icon, { height: chatCardTitleType(fontScale).lineHeight }]}>
            {icon}
          </View>
        ) : null}
        {onOpen ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={[title, showText ? text : null].filter(Boolean).join('. ')}
            accessibilityHint={onOpenHint ?? t('chat.card.moreOptions', 'More options')}
            hitSlop={{ top: 12, bottom: 8 }}
            onPress={onOpen}
            style={({ pressed }) => [styles.words, pressed && pressedStyle]}
          >
            {words}
          </Pressable>
        ) : (
          <View style={styles.words}>{words}</View>
        )}
        {onClose ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('chat.card.notNow', 'Not now')}
            accessibilityState={{ disabled: later?.disabled === true }}
            disabled={later?.disabled}
            onPress={onClose}
            style={({ pressed }) => [styles.close, pressed && pressedStyle]}
          >
            <X size={18} strokeWidth={2} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      {problem ? (
        <CardProblem problem={problem} underIcon={Boolean(icon)} fontScale={fontScale} />
      ) : null}
      {children}
      {actionsUnread ? (
        <View style={styles.actions} />
      ) : (
        <MobileNativeChatCardActions
          asks={`${step ?? ''}\0${title}`}
          actions={actions}
          filled={filled}
          quiet={quiet}
          fontScale={fontScale}
        />
      )}
    </View>
  )
}

function CardProblem({
  problem,
  underIcon,
  fontScale
}: {
  problem: MobileNativeChatCardProblem
  /** Its glyph sits under the card's, and its words under the title. */
  underIcon: boolean
  fontScale: number
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const type = chatCardTextType(fontScale)
  const Icon = problem.tone === 'red' ? AlertCircle : AlertTriangle
  return (
    <View
      accessible
      accessibilityLiveRegion="polite"
      style={[styles.problem, underIcon && styles.problemUnderIcon]}
    >
      <View
        style={[
          styles.problemIcon,
          underIcon && styles.problemIconColumn,
          { height: type.lineHeight }
        ]}
      >
        <Icon
          size={16}
          strokeWidth={2}
          color={problem.tone === 'red' ? colors.statusRed : colors.statusAmberText}
        />
      </View>
      <Text style={[styles.problemText, type]}>{problem.text}</Text>
    </View>
  )
}

/** Two short buttons share a line, the main one last, under the thumb; more, or longer, stack with it first. */
export function MobileNativeChatCardActions({
  asks = '',
  actions,
  filled = true,
  quiet = false,
  fontScale
}: {
  /** What the card asks: the same buttons can answer its next question. */
  asks?: string
  actions: readonly MobileNativeChatCardAction[]
  filled?: boolean
  /** None is better than the others, so they keep their own order. */
  quiet?: boolean
  fontScale: number
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const wasRead = useReadBeforePress(
    [asks, ...actions.map(({ label }) => label)].join('\0'),
    ALIKE_TAP_MS
  )
  if (actions.length === 0) {
    return null
  }
  const stacks =
    actions.length !== 2 || actions.some(({ label }) => label.length * fontScale > SHARED_LABEL)
  const buttons = actions.map((action, index) => (
    <MobileNativeChatCardButton
      key={action.label}
      action={{ ...action, onPress: () => void (wasRead() && action.onPress()) }}
      kind={filled && !quiet && index === 0 ? 'filled' : 'soft'}
      shares={!stacks}
      fontScale={fontScale}
    />
  ))
  return (
    // The next card comes up where this one was, as the chat keeps its end in view.
    <ReadFirst alike style={[styles.actions, stacks && styles.stacked]}>
      {stacks || quiet ? buttons : buttons.toReversed()}
    </ReadFirst>
  )
}

/** The longest label that fits half a narrow phone's card. */
const SHARED_LABEL = 15

const stylesSheet = themedStyleSheet((colors) => ({
  card: chatCardSurface(colors),
  head: { flexDirection: 'row', alignItems: 'flex-start', paddingLeft: CHAT_CARD_INSET },
  headAlone: { paddingRight: CHAT_CARD_INSET },
  icon: {
    minWidth: CHAT_CARD_ICON,
    marginRight: spacing.md,
    alignItems: 'center',
    justifyContent: 'center'
  },
  words: { flex: 1, minWidth: 0 },
  title: { color: colors.textPrimary },
  text: { marginTop: spacing.xxs, color: colors.textMuted },
  // A full target whose glyph sits on the title's line, as far from the edge as the words are.
  close: {
    width: 44,
    height: 44,
    marginTop: -11,
    marginBottom: -11,
    marginRight: -5,
    alignItems: 'center',
    justifyContent: 'center'
  },
  note: {
    marginTop: spacing.sm,
    paddingHorizontal: CHAT_CARD_INSET,
    color: colors.textMuted
  },
  problem: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
    paddingHorizontal: CHAT_CARD_INSET
  },
  problemUnderIcon: { gap: spacing.md },
  problemIcon: { justifyContent: 'center' },
  problemIconColumn: { width: CHAT_CARD_ICON, alignItems: 'center' },
  problemText: { flex: 1, color: colors.textPrimary },
  actions: {
    flexDirection: 'row',
    gap: CHAT_CARD_INSET,
    minHeight: CHAT_CARD_BUTTON,
    marginTop: spacing.md + spacing.xxs
  },
  stacked: { flexDirection: 'column' }
}))
