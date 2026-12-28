import { memo } from 'react'
import { Pressable, Text, View } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { formatAgentTypeLabel } from '../../../../src/shared/agent-status/presentation/agent-type-label'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { BOT_LANE } from '../../bots/avatars/BotFace'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'

type MobileBotWorkerSubRowProps = {
  worker: AgentListRow
  displayName: string
  isFirst: boolean
  isLast: boolean
  onOpen: (worker: AgentListRow) => void
}

const ROW_HEIGHT = 26

/**
 * Continuous rounded tree-branch child Worker sub-row rendered beneath its parent Bot
 * when expanded in the Folders tab.
 */
function MobileBotWorkerSubRowComponent(props: MobileBotWorkerSubRowProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { worker, displayName, isFirst, isLast, onOpen } = props
  const agentType = worker.entry.agent.agentType
  const modelLabel = formatAgentTypeLabel(agentType, '')
  const topY = isFirst ? 2 : 0
  const branchPath = isLast
    ? `M 4 ${topY} V 9 Q 4 13 8 13 H 13`
    : `M 4 ${topY} V 26 M 4 7 V 9 Q 4 13 8 13 H 13`

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[displayName, modelLabel].filter(Boolean).join(', ')}
      onPress={() => onOpen(worker)}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <Svg width={14} height={ROW_HEIGHT} viewBox="0 0 14 26" style={styles.branch}>
        <Path
          d={branchPath}
          fill="none"
          stroke={colors.textSecondary}
          strokeOpacity={0.42}
          strokeWidth={1.3}
          strokeLinecap="round"
        />
      </Svg>
      <View style={styles.iconSlot}>
        {agentType ? <MobileAgentIcon agentId={agentType} size={13} /> : null}
      </View>
      <Text numberOfLines={1} ellipsizeMode="tail" style={styles.name}>
        {displayName}
      </Text>
      {modelLabel ? (
        <Text numberOfLines={1} style={styles.model}>
          {modelLabel}
        </Text>
      ) : null}
    </Pressable>
  )
}

function areWorkerSubRowPropsEqual(
  prev: MobileBotWorkerSubRowProps,
  next: MobileBotWorkerSubRowProps
): boolean {
  return (
    prev.displayName === next.displayName &&
    prev.isFirst === next.isFirst &&
    prev.isLast === next.isLast &&
    prev.onOpen === next.onOpen &&
    areStructurallyEqual(prev.worker, next.worker)
  )
}

export const MobileBotWorkerSubRow = memo(MobileBotWorkerSubRowComponent, areWorkerSubRowPropsEqual)

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: ROW_HEIGHT,
    paddingLeft: spacing.lg + BOT_LANE + spacing.md,
    paddingRight: spacing.lg
  },
  pressed: { backgroundColor: colors.translucentFill },
  branch: {
    flexShrink: 0
  },
  iconSlot: {
    width: 15,
    height: 15,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  name: {
    flex: 1,
    minWidth: 0,
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '400',
    color: colors.textPrimary
  },
  model: {
    flexShrink: 0,
    marginLeft: spacing.xs,
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '400',
    color: colors.textSecondary,
    opacity: 0.62
  }
}))
