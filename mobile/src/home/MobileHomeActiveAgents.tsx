import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { Text, useWindowDimensions, View } from 'react-native'
import type { AgentListRow } from '../agents/agent-list-rows'
import { MobileAgentListRows, type AgentListRowHandlers } from '../agents/MobileAgentListRows'
import { ArrivalFade } from '../components/motion/ArrivalFade'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { HostProfile } from '../host-catalog/host-profile'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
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
  /** A connected computer's first read is still out, or a dialing one is still in its grace. */
  pending: boolean
  /** Fills the rows not in yet while pending; a card of its own when no row is. */
  placeholder: ReactNode
  onSeeAll: () => void
}

/**
 * Feed's short list of agents waiting on the user or working, those waiting first. While a computer's
 * first read is out, placeholders keep the rows' room; once the reads are in it shows the rows, or one
 * "Nothing running" row, so Computers below don't move. A computer still dialing after the others have
 * answered and a short grace has passed doesn't hold the room: its rows join when they arrive, which
 * can grow the section then. The recorded preview follows those rows, so the next launch keeps room.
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
  const count = props.rows.length
  const shownCount = shown.length
  const shownKeys = JSON.stringify(shown.map((row) => row.key))
  const { keys, heights, onRowLayout } = useShownRowHeights(shownKeys)
  useEffect(() => {
    if (props.pending || keys !== shownKeys) {
      return
    }
    recordFeedPreviewLayout({ active: { count: shownCount, heights, width, fontScale } })
  }, [props.pending, keys, heights, shownKeys, shownCount, width, fontScale])
  const settled = !props.pending && count > 0
  const rows =
    shown.length > 0 ? (
      <ArrivalFade animate={arriving && !reduceMotion}>
        <MobileAgentListRows
          rows={shown}
          footer="workspace"
          nameDesktop={props.hosts.length > 1}
          hosts={props.hosts}
          handlers={props.handlers}
          staleStateEmpty
          onRowLayout={onRowLayout}
        />
      </ArrivalFade>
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

type ShownHeights = { keys: string; heights: readonly number[] }

/** The shown rows' drawn heights in order, committed only once every current row has one. */
function useShownRowHeights(shownKeys: string) {
  const order = useRef<readonly string[]>([])
  const heights = useRef(new Map<string, number>())
  const [measured, setMeasured] = useState<ShownHeights>({ keys: '', heights: [] })
  const commit = useCallback(() => {
    const all: number[] = []
    for (const key of order.current) {
      const height = heights.current.get(key)
      if (height === undefined) {
        return
      }
      all.push(height)
    }
    const keys = JSON.stringify(order.current)
    setMeasured((previous) =>
      previous.keys === keys && areStructurallyEqual(previous.heights, all)
        ? previous
        : { keys, heights: all }
    )
  }, [])
  useLayoutEffect(() => {
    const keys: string[] = JSON.parse(shownKeys)
    order.current = keys
    for (const key of heights.current.keys()) {
      if (!keys.includes(key)) {
        heights.current.delete(key)
      }
    }
    commit()
  }, [shownKeys, commit])
  // A hidden tab lays out at zero; that is not a height to keep.
  const onRowLayout = useCallback(
    (key: string, height: number) => {
      if (height > 0 && heights.current.get(key) !== height) {
        heights.current.set(key, height)
        commit()
      }
    },
    [commit]
  )
  return { ...measured, onRowLayout }
}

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
