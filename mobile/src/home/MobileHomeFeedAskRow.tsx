import { memo, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { AgentListRow } from '../agents/agent-list-rows'
import { agentRowSwipeActions, type AgentListRowHandlers } from '../agents/agent-row-swipe-actions'
import { LitRow } from '../components/list/LitRow'
import { PressWash } from '../components/list/PressWash'
import { SwipeRowActions } from '../components/list/SwipeRowActions'
import type { HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { MobileForkMarkedName } from '../session/fork/MobileForkMarkedName'
import { mobileForkAccessibleName } from '../session/fork/mobile-fork-marked-name'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { homeListStylesSheet } from './home-list-styles'

/**
 * One Needs you row, on the Working rows' two lines: who asks (a bot or a chat) with its
 * face or agent mark on the left, then what it asks, how many more it has, and its age. Every row
 * here waits on you, so none carries a state icon.
 */
export const MobileHomeFeedAskRow = memo(function MobileHomeFeedAskRow(props: {
  leading: ReactNode
  title: string
  forked?: boolean
  /** Its workspace or project, when the title alone doesn't tell it from another row. */
  detail?: string | null
  /** Named when another row has the same title. */
  computer: HostProfile | null
  ask: string
  /** Its asks behind this one. */
  more: number
  age: string
  /** Its computer isn't answering, so this is what waited when it last did. */
  dimmed: boolean
  /** What it asks stands beside Feed. */
  lit: boolean
  onPress: () => void
  /** Present when the row backs a single agent chat, giving it Sessions' swipe and action menu. */
  agent?: AgentListRow
  handlers?: AgentListRowHandlers
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const list = useThemedStyles(homeListStylesSheet)
  const { agent, handlers } = props
  const computer = useHostDisplay(props.computer).title
  const place = props.computer ? null : props.detail
  // The computer leads, so a long project can't push it out.
  const ask = props.computer
    ? [computer, props.detail, props.ask].filter(Boolean).join(' · ')
    : props.ask
  const more = props.more > 0 ? `+${props.more}` : null
  const swipe = agent && handlers ? agentRowSwipeActions(agent, handlers, colors, t) : {}
  const longPress =
    agent && handlers
      ? () => {
          triggerMediumImpact()
          handlers.onLongPress(agent)
        }
      : undefined
  const unread = agent?.unread === true
  const accessibilityActions = [
    ...(longPress && agent
      ? [
          {
            name: 'longpress',
            label: t('agents.list.actions', 'Actions for {{title}}', { title: agent.title })
          }
        ]
      : []),
    ...(swipe.leading ? [{ name: 'read', label: swipe.leading.accessibilityLabel }] : []),
    ...(swipe.trailing ? [{ name: 'clear', label: swipe.trailing.accessibilityLabel }] : [])
  ]
  return (
    <SwipeRowActions key={agent?.key} {...swipe} inMenu>
      {(guardPress) => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[
            props.forked ? mobileForkAccessibleName(props.title, t) : props.title,
            unread ? t('agents.list.unread', 'Unread') : null,
            place,
            ask,
            more,
            props.age
          ]
            .filter(Boolean)
            .join(', ')}
          aria-current={props.lit || undefined}
          accessibilityActions={accessibilityActions.length > 0 ? accessibilityActions : undefined}
          onAccessibilityAction={
            accessibilityActions.length > 0
              ? (event) => {
                  if (event.nativeEvent.actionName === 'longpress') {
                    longPress?.()
                  } else if (event.nativeEvent.actionName === 'read') {
                    swipe.leading?.onPress()
                  } else if (event.nativeEvent.actionName === 'clear') {
                    swipe.trailing?.onPress()
                  }
                }
              : undefined
          }
          onPress={guardPress(props.onPress)}
          onLongPress={longPress}
          delayLongPress={longPress ? 400 : undefined}
          style={[list.row, styles.row, props.dimmed && list.rowDisabled]}
        >
          {({ pressed }) => (
            <>
              {props.lit ? <LitRow /> : null}
              {pressed ? <PressWash /> : null}
              <View style={list.status}>{props.leading}</View>
              <View style={styles.text}>
                <Text style={styles.title} numberOfLines={1}>
                  {props.forked ? <MobileForkMarkedName name={props.title} /> : props.title}
                </Text>
                <View style={styles.askLine}>
                  {place ? (
                    <Text style={styles.place} numberOfLines={1}>
                      {place}
                    </Text>
                  ) : null}
                  <Text style={styles.ask} numberOfLines={1}>
                    {place ? `· ${ask}` : ask}
                  </Text>
                  {more ? <Text style={styles.more}>{more}</Text> : null}
                  <Text style={styles.age}>{props.age}</Text>
                </View>
              </View>
            </>
          )}
        </Pressable>
      )}
    </SwipeRowActions>
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  // Opaque so swipe actions stay hidden behind the row; the press wash layers over it.
  row: { backgroundColor: colors.groupedPage },
  text: {
    flex: 1,
    minWidth: 0,
    paddingTop: 9,
    paddingBottom: 11,
    paddingRight: spacing.lg,
    gap: 1
  },
  title: { ...type.rowTitle, fontWeight: '500', color: colors.textPrimary },
  askLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  // Shrinks before the place, which only gives way to keep the age on screen.
  ask: { ...type.rowSubtitle, flexShrink: 1000, maxWidth: '80%', color: colors.textMuted },
  // A long name gives way, so what it asks stays readable.
  place: {
    ...type.rowSubtitle,
    flexShrink: 1,
    maxWidth: '40%',
    marginRight: -spacing.xs,
    color: colors.textMuted
  },
  more: { ...type.rowSubtitle, flexShrink: 0, color: colors.textMuted },
  age: { ...type.meta, flexShrink: 0, marginLeft: 'auto', color: colors.textMuted }
}))
