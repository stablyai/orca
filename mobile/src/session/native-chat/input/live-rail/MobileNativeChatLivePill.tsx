import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { CircleAlert, ListChecks } from 'lucide-react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { ArrivalFade } from '../../../../components/motion/ArrivalFade'
import { feedback } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  chatMetaType,
  chatRowType
} from '../../transcript/messages/mobile-native-chat-message-styles'
import { BackgroundTaskKindIcon } from '../tasks/BackgroundTaskKindIcon'
import type { LiveRailPill } from './mobile-native-chat-live-rail-model'

const GLYPH = 16
const LOGO = 14
// Three faces say "several" without turning the pill into a crowd.
const MAX_FACES = 3

export type LivePillStop = {
  label: string
  accessibilityLabel: string
  pending: boolean
  onPress: () => void
}

/** One kind of live work above the composer: its glyph, words and time; alone, it fills the row
 *  and carries its Stop. */
export function MobileNativeChatLivePill({
  pill,
  words,
  detail,
  time,
  stop,
  accessibilityLabel,
  fontScale,
  animate,
  onOpen
}: {
  pill: LiveRailPill
  words: string | null
  /** A lone pill's second words: a command's latest output, a worker's note. */
  detail: string | null
  time: string | null
  stop: LivePillStop | null
  accessibilityLabel: string
  fontScale: number
  /** A pill that joins a shown rail fades in; the rail's first pills arrive with it. */
  animate: boolean
  onOpen: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const toneStyle =
    pill.kind === 'failed' ? styles.red : pill.kind === 'needs-you' ? styles.amber : null
  return (
    <View
      style={[
        styles.pill,
        pill.lone ? styles.lone : pill.kind === 'plan' ? styles.shrinks : null,
        toneStyle
      ]}
      testID={`live-pill-${pill.kind}`}
    >
      <ArrivalFade animate={animate}>
        <View style={styles.inner}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            style={({ pressed }) => [styles.body, pressed && styles.pressed]}
            onPress={onOpen}
          >
            <Glyph
              pill={pill}
              color={pill.kind === 'failed' ? colors.statusRed : colors.textMuted}
            />
            {words ? (
              <Text
                style={[
                  styles.words,
                  chatRowType(fontScale),
                  pill.kind === 'needs-you' && styles.amberWords,
                  pill.kind === 'failed' && styles.redWords
                ]}
                numberOfLines={1}
              >
                {words}
              </Text>
            ) : null}
            {detail ? (
              <Text style={[styles.detail, chatMetaType(fontScale)]} numberOfLines={1}>
                {detail}
              </Text>
            ) : null}
            {time ? (
              // Reticks every second; the label carries the state instead.
              <Text
                style={[styles.time, chatMetaType(fontScale)]}
                importantForAccessibility="no"
                accessibilityElementsHidden
              >
                {time}
              </Text>
            ) : null}
          </Pressable>
          {stop ? (
            <MobilePendingButton
              label={stop.label}
              accessibilityLabel={stop.accessibilityLabel}
              style={styles.stop}
              labelStyle={[styles.stopLabel, chatRowType(fontScale)]}
              spinnerColor={colors.textSecondary}
              pending={stop.pending}
              onPress={stop.onPress}
            />
          ) : null}
        </View>
      </ArrivalFade>
    </View>
  )
}

function Glyph({ pill, color }: { pill: LiveRailPill; color: string }): ReactNode {
  const styles = useThemedStyles(stylesSheet)
  if (pill.kind === 'failed') {
    return <CircleAlert size={GLYPH} color={color} strokeWidth={2} />
  }
  if (pill.kind === 'plan') {
    return <ListChecks size={GLYPH} color={color} strokeWidth={2} />
  }
  if (pill.kind === 'tasks') {
    return (
      <BackgroundTaskKindIcon kind={pill.task?.row.kind ?? 'command'} size={GLYPH} color={color} />
    )
  }
  const faces = [...new Set(pill.agents.map((worker) => worker.agent ?? 'unknown'))].slice(
    0,
    MAX_FACES
  )
  return (
    <View style={styles.faces}>
      {faces.map((agent, index) => (
        <View
          key={agent}
          style={[
            styles.face,
            pill.kind === 'needs-you' && styles.amberFace,
            index > 0 && styles.faceOverlap
          ]}
        >
          <MobileAgentIcon agentId={agent} size={LOGO} />
        </View>
      ))}
    </View>
  )
}

const PILL_HEIGHT = 40
const FACE = 22

const stylesSheet = themedStyleSheet((colors) => ({
  pill: {
    minHeight: PILL_HEIGHT,
    borderRadius: PILL_HEIGHT / 2,
    backgroundColor: colors.chatPanel,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    overflow: 'hidden',
    flexShrink: 0,
    minWidth: 0
  },
  // The plan gives up its words first when the row runs short.
  shrinks: { flexShrink: 1 },
  lone: { flex: 1 },
  amber: {
    backgroundColor: `${colors.statusAmber}22`,
    borderColor: `${colors.statusAmber}66`
  },
  red: {
    backgroundColor: `${colors.statusRed}1f`,
    borderColor: `${colors.statusRed}66`
  },
  inner: { flexDirection: 'row', alignItems: 'stretch', minHeight: PILL_HEIGHT },
  body: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 12,
    paddingRight: 14
  },
  pressed: { opacity: feedback.pressedOpacity },
  words: { flexShrink: 1, minWidth: 0, color: colors.textPrimary, fontWeight: '500' },
  amberWords: { color: colors.statusAmberText },
  redWords: { color: colors.statusRed },
  detail: { flex: 1, minWidth: 0, color: colors.textMuted },
  time: { marginLeft: 'auto', color: colors.textMuted, fontVariant: ['tabular-nums'] },
  stop: {
    minWidth: 72,
    alignItems: 'center',
    justifyContent: 'center',
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: colors.borderSubtle
  },
  stopLabel: { color: colors.textPrimary, fontWeight: '600' },
  faces: { flexDirection: 'row', alignItems: 'center' },
  face: {
    width: FACE,
    height: FACE,
    borderRadius: FACE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.chatPanel,
    borderWidth: 2,
    borderColor: colors.chatPanel
  },
  amberFace: { backgroundColor: colors.bgRaised, borderColor: colors.bgRaised },
  faceOverlap: { marginLeft: -8 }
}))
