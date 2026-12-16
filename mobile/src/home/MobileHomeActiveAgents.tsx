import { memo, useEffect, useState, type ReactNode } from 'react'
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import type { AgentListRow } from '../agents/agent-list-rows'
import { agentWorkersDisclosureKey } from '../agents/agent-list-window'
import { MobileAgentListRows, type AgentListRowHandlers } from '../agents/MobileAgentListRows'
import { ArrivalFade } from '../components/motion/ArrivalFade'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { HostProfile } from '../host-catalog/host-profile'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { isDisclosureOpen } from '../worktree/agent-lineage/agent-child-disclosure'
import { areStructurallyEqual } from '../worktree/catalog/structural-equality'
import { recordFeedPreviewLayout } from './feed-preview-layout'
import { HOME_ROW_TEXT_INSET, homeListStylesSheet } from './home-list-styles'
import { MobileHomeSectionHeading } from './MobileHomeSectionHeading'

// Enough to act on without pushing Desktops off the first screen; the Agents tab has the rest.
export const ACTIVE_ROWS_SHOWN = 3
// An agent row with its preview line: the height "Nothing running" keeps.
export const ACTIVE_ROW_HEIGHT = 82

type ActiveAgentsProps = {
  handlers: AgentListRowHandlers
  rows: readonly AgentListRow[]
  hosts: readonly HostProfile[]
  /** No section sits above it. */
  first: boolean
  /** A computer's first read is still out. */
  pending: boolean
  /** Fills the rows not in yet while pending; a card of its own when no row is. */
  placeholder: ReactNode
  onSeeAll: () => void
}

/**
 * Feed's short list of agents waiting on the user or working, those waiting first. While a computer's
 * first read is out, placeholders keep the rows' room; once every read is in it shows the rows, or one
 * "Nothing running" row, so Computers below never move.
 */
export const MobileHomeActiveAgents = memo(function MobileHomeActiveAgents(
  props: ActiveAgentsProps
) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(homeListStylesSheet)
  const ownStyles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()
  const { width, fontScale } = useWindowDimensions()
  const shown = props.rows.slice(0, ACTIVE_ROWS_SHOWN)
  // Rows that land in a placeholder's room fade in; rows Home already had at launch just draw.
  const [arriving] = useState(props.rows.length === 0 && props.pending)
  const [rowsHeight, setRowsHeight] = useState(0)
  const count = props.rows.length
  const shownCount = shown.length
  // Open workers aren't drawn on the next launch, so their height isn't one to predict.
  const workersOpen = shown.some(
    (row) => row.workers.length > 0 && isDisclosureOpen(agentWorkersDisclosureKey(row.key))
  )
  useEffect(() => {
    if (props.pending || workersOpen || (shownCount > 0 && rowsHeight === 0)) {
      return
    }
    // The rows' own height, less the hairlines between them, split evenly: the card's total is what holds.
    const each = (rowsHeight - (shownCount - 1) * StyleSheet.hairlineWidth) / shownCount
    recordFeedPreviewLayout({
      active: { count, heights: Array.from({ length: shownCount }, () => each), width, fontScale }
    })
  }, [props.pending, workersOpen, rowsHeight, count, shownCount, width, fontScale])
  const settled = !props.pending && count > 0
  const rows =
    shown.length > 0 ? (
      <View onLayout={(event) => setRowsHeight(event.nativeEvent.layout.height)}>
        <ArrivalFade animate={arriving && !reduceMotion}>
          <MobileAgentListRows
            rows={shown}
            footer="workspace"
            nameDesktop={props.hosts.length > 1}
            hosts={props.hosts}
            handlers={props.handlers}
            staleStateEmpty
          />
        </ArrivalFade>
      </View>
    ) : null
  return (
    <>
      <MobileHomeSectionHeading
        flush
        title={t('home.activeAgents.heading', 'Active')}
        count={settled ? count : undefined}
        aside={settled ? t('home.activeAgents.seeAll', 'See all agents') : undefined}
        onAsidePress={settled ? props.onSeeAll : undefined}
        first={props.first}
      />
      {props.pending && shown.length === 0 ? (
        props.placeholder
      ) : (
        <View style={styles.group}>
          {rows ?? (
            <View style={ownStyles.empty}>
              <Text style={ownStyles.emptyText} numberOfLines={1}>
                {t('home.activeAgents.nothingRunning', 'Nothing running')}
              </Text>
            </View>
          )}
          {props.pending ? props.placeholder : null}
        </View>
      )}
    </>
  )
}, areActivePropsEqual)

// The placeholder is drawn by Feed per render; it is memoized there, so compare it by identity.
function areActivePropsEqual(previous: ActiveAgentsProps, next: ActiveAgentsProps): boolean {
  const { placeholder: previousPlaceholder, ...previousRest } = previous
  const { placeholder: nextPlaceholder, ...nextRest } = next
  return previousPlaceholder === nextPlaceholder && areStructurallyEqual(previousRest, nextRest)
}

const stylesSheet = themedStyleSheet((colors) => ({
  empty: { height: ACTIVE_ROW_HEIGHT, justifyContent: 'center', paddingLeft: HOME_ROW_TEXT_INSET },
  emptyText: { ...type.rowTitle, color: colors.textMuted }
}))
