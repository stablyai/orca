import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import type { HostProfile } from '../host-catalog/host-profile'
import { HOME_ROW_TEXT_INSET, homeListStylesSheet } from '../home/home-list-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { AgentListFlatItem } from './agent-list-flat-items'
import {
  AGENT_WORKER_INDENT,
  MobileAgentListRow,
  type AgentListRowHandlers
} from './MobileAgentListRows'

/** Renders one virtualized agent row or idle-fold row inside its rounded inset group cell. */
export function MobileAgentFlatRowItem(props: {
  item: Exclude<AgentListFlatItem, { kind: 'heading' }>
  hostById: ReadonlyMap<string, HostProfile>
  now: number
  handlers: AgentListRowHandlers
  onToggle: (key: string) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const { item } = props
  const depth = item.kind === 'row' ? item.row.depth : 0
  return (
    <View
      style={[
        homeListStyles.virtualGroupCell,
        item.firstInGroup && homeListStyles.virtualGroupFirst,
        item.lastInGroup && homeListStyles.virtualGroupLast
      ]}
    >
      {item.showSeparator ? (
        <View
          style={[
            homeListStyles.separator,
            { marginLeft: HOME_ROW_TEXT_INSET + depth * AGENT_WORKER_INDENT }
          ]}
        />
      ) : null}
      {item.kind === 'idle-fold' ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: item.open }}
          style={({ pressed }) => [styles.foldRow, pressed && homeListStyles.rowPressed]}
          onPress={() => props.onToggle(item.idleKey)}
        >
          <Text style={styles.foldLabel}>
            {t('agents.list.idleCount', '{{count}} idle', { count: item.count })}
          </Text>
          {item.open ? (
            <ChevronDown size={15} color={colors.textMuted} />
          ) : (
            <ChevronRight size={15} color={colors.textMuted} />
          )}
        </Pressable>
      ) : (
        <MobileAgentListRow
          row={item.row}
          host={props.hostById.get(item.row.hostId) ?? null}
          footer={item.footer}
          nameDesktop={item.nameDesktop}
          now={props.now}
          workersOpen={item.workersOpen}
          onToggleWorkers={props.onToggle}
          handlers={props.handlers}
          visibilityKey={item.key}
        />
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  foldRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 44,
    paddingLeft: HOME_ROW_TEXT_INSET,
    paddingRight: spacing.lg
  },
  foldLabel: { fontSize: 14, color: colors.textSecondary }
}))
