import { AlarmClock, Check, CircleAlert, CircleStop, Clock } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { agentListStatusNeedsYou } from '../../../../src/shared/agent-status/presentation/agent-list-status'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { agentStateLabel } from '../../worktree/agent-lineage/agent-row-display'
import { agentRowShownAt, agentRowWorkingSince, type AgentListRow } from '../agent-list-rows'
import { agentRowGlyph } from '../agent-row-glyph'
import { agentRowSlotWord, type AgentRowSlot } from '../agent-row-slot'
import { useAgentAge } from '../presentation/AgentRelativeTime'
import { AgentSpinner } from '../presentation/AgentSpinner'
import { AgentQuestionIcon } from '../presentation/AgentStateDot'
import { threadPlace } from './row-thread'
import { useSnoozeTime } from './use-snooze-time'

const GLYPH = 14

type Mark = { glyph: ReactNode; word?: { text: string; color: string } }

/** A thread's state, then its age: a working one's since it started, a snoozed one's end. */
export function ThreadRowCorner(props: {
  row: AgentListRow
  slot: AgentRowSlot
  /** Snoozed and Done are named by their heading. */
  headed: boolean
  visibilityKey?: string
}) {
  const { row, slot } = props
  const styles = useThemedStyles(stylesSheet)
  const mark = useThreadMark(props)
  const until = useSnoozeTime(slot === 'until' ? row.thread?.until : undefined)
  const at = slot === 'working' ? agentRowWorkingSince(row) : agentRowShownAt(row)
  const age = useAgentAge(until ? 0 : at)
  return (
    <View
      style={styles.corner}
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {mark?.glyph}
      {mark?.word ? (
        <Text style={[styles.word, { color: mark.word.color }]} numberOfLines={1}>
          {mark.word.text}
        </Text>
      ) : null}
      {until || age ? <Text style={styles.age}>{until || age}</Text> : null}
    </View>
  )
}

function useThreadMark({
  row,
  slot,
  headed,
  visibilityKey
}: Parameters<typeof ThreadRowCorner>[0]): Mark | null {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  // Its own place: a worker under a snoozed or done thread still says how it is doing.
  const place = threadPlace(row.thread)
  if (place !== 'open') {
    const Glyph = place === 'done' ? Check : Clock
    return headed ? null : { glyph: <Glyph size={GLYPH} color={colors.textMuted} /> }
  }
  if (row.stale) {
    return null
  }
  if (agentListStatusNeedsYou(row.dotState)) {
    return {
      glyph: <AgentQuestionIcon size={GLYPH} />,
      word: { text: t('agents.sections.needsYou', 'Needs you'), color: colors.agentQuestionText }
    }
  }
  const spinner = (
    <AgentSpinner status={agentRowGlyph(row, true, slot)} visibilityKey={visibilityKey} />
  )
  // News comes before background tasks and the user's own Stop, as on desktop.
  if (row.unread && ['done', 'idle', 'monitoring', 'interrupted'].includes(row.dotState)) {
    return slot === 'woke'
      ? wokeMark(t, colors)
      : { glyph: <AgentSpinner status="done" visibilityKey={visibilityKey} /> }
  }
  switch (slot) {
    case 'woke':
      return wokeMark(t, colors)
    case 'failed':
    case 'limited':
    case 'stopped': {
      const word = agentRowSlotWord(slot, t, colors)
      const Glyph = slot === 'stopped' ? CircleStop : CircleAlert
      return word && { glyph: <Glyph size={GLYPH} color={word.color} />, word }
    }
    case 'working':
      return { glyph: spinner }
    case 'until':
    case 'time':
      // A computer that sends no read verdicts still tells a finished thread from an idle one.
      if (row.dotState === 'done' && row.unread === undefined) {
        return { glyph: <AgentSpinner status="done" visibilityKey={visibilityKey} /> }
      }
      return row.dotState === 'unconfirmed' || row.dotState === 'unverifiable'
        ? {
            glyph: <AgentSpinner status="unconfirmed" />,
            word: { text: agentStateLabel(row.dotState, t), color: colors.statusAmberText }
          }
        : null
  }
}

function wokeMark(
  t: ReturnType<typeof useMobileTranslation>,
  colors: ReturnType<typeof useMobileColors>
): Mark {
  return {
    glyph: <AlarmClock size={GLYPH} color={colors.textPrimary} />,
    word: agentRowSlotWord('woke', t, colors) ?? undefined
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  corner: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0, maxWidth: '65%' },
  word: { ...type.meta, flexShrink: 1, fontWeight: '500' },
  age: { ...type.meta, flexShrink: 0, color: colors.textMuted }
}))
