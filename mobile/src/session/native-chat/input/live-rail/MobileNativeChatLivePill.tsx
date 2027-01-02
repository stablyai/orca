import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { CircleAlert, CircleCheck, ListChecks } from 'lucide-react-native'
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
import { MobileNativeChatStopCircle, STOP_CIRCLE_SIZE } from './MobileNativeChatStopCircle'

const GLYPH = 16
const LOGO = 14
// Three faces say "several" without turning the pill into a crowd.
const MAX_FACES = 3

export type LivePillStop = {
  taskId: string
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
  const failed = pill.kind === 'failed' || pill.failures > 0
  const toneStyle = failed ? styles.red : pill.kind === 'needs-you' ? styles.amber : null
  return (
    <View
      style={[styles.pill, pill.lone ? styles.lone : styles.capped, toneStyle]}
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
            <View style={styles.glyph}>
              <Glyph pill={pill} color={failed ? colors.statusRed : colors.textMuted} />
            </View>
            {words ? (
              <Text
                style={[
                  styles.words,
                  chatRowType(fontScale),
                  pill.kind === 'needs-you' && styles.amberWords,
                  failed && styles.redWords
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
                numberOfLines={1}
                importantForAccessibility="no"
                accessibilityElementsHidden
              >
                {time}
              </Text>
            ) : null}
          </Pressable>
          {stop ? (
            <View style={styles.stop}>
              <MobileNativeChatStopCircle
                // The next task that runs takes this one's place.
                key={stop.taskId}
                accessibilityLabel={stop.accessibilityLabel}
                pending={stop.pending}
                onPress={stop.onPress}
              />
            </View>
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
  if (pill.kind === 'finished') {
    const Mark = pill.failures ? CircleAlert : CircleCheck
    return <Mark size={GLYPH} color={color} strokeWidth={2} />
  }
  if (pill.kind === 'plan') {
    return <ListChecks size={GLYPH} color={color} strokeWidth={2} />
  }
  if (pill.kind === 'workflows') {
    return <BackgroundTaskKindIcon kind="workflow" size={GLYPH} color={color} />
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
const CAPPED_WIDTH = 240
const FACE = 22

const stylesSheet = themedStyleSheet((colors, scheme) => ({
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
  // In a row that scrolls, a long name cuts off inside its pill instead of widening it.
  capped: { maxWidth: CAPPED_WIDTH },
  // Alone, it fills the row and shrinks inside it instead of widening past the edge.
  lone: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
  amber: {
    // Fainter in light, so its words keep 4.5:1 on it.
    backgroundColor: `${colors.statusAmber}${scheme === 'dark' ? '22' : '14'}`,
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
  redWords: { color: scheme === 'dark' ? colors.statusRed : colors.answerCardDestructiveText },
  detail: { flex: 1, minWidth: 0, color: colors.textMuted },
  time: {
    marginLeft: 'auto',
    flexShrink: 0,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  // The circle sits 4 pt inside the pill's end, as the composer's controls sit inside its box.
  stop: { justifyContent: 'center', paddingRight: (PILL_HEIGHT - STOP_CIRCLE_SIZE) / 2 },
  glyph: { flexShrink: 0 },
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
