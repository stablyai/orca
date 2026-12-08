import { Text, View } from 'react-native'
import { Gauge, Lightbulb } from '../components/icons/app-icons'
import type { BotRowStatus } from '../../../src/shared/bots/bot-row-status'
import type { WorktreeStatus } from '../../../src/shared/worktree/row-display/worktree-status-rollup'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { MobileBotAvatarSource } from './host-bot-row-facts'
import { MobileBotAvatar } from './MobileBotAvatar'

/** A bot's 32 pt picture with its status at the corner, or the amber gauge on a usage limit. */
export function MobileBotRowAvatar({
  avatar,
  dot,
  stopped = false,
  surface
}: {
  avatar: MobileBotAvatarSource
  dot: BotRowStatus | null
  stopped?: boolean
  surface?: string
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <>
      <MobileBotAvatar avatar={avatar} size={32} />
      {stopped ? (
        <View style={[styles.status, surface ? { backgroundColor: surface } : null]}>
          <Gauge size={12} color={colors.statusAmber} />
        </View>
      ) : (
        <MobileBotRowStatus dot={dot} surface={surface} />
      )}
    </>
  )
}

/** A row picture's status at its corner, ringed in the surface it sits on; none draws nothing. */
export function MobileBotRowStatus({
  dot,
  surface
}: {
  dot: WorktreeStatus | null
  /** The row's background, when it isn't the page's (a grouped panel). */
  surface?: string
}) {
  const styles = useThemedStyles(stylesSheet)
  return dot && dot !== 'active' && dot !== 'done' ? (
    <View style={[styles.status, surface ? { backgroundColor: surface } : null]}>
      <AgentSpinner status={dot} />
    </View>
  ) : null
}

/** What needs you, as one badge wherever it's counted: rows, the folded Bots header, the Items tab. */
export function MobileBotNeedsYouCount({ count }: { count: number }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View
      style={styles.badge}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('bots.items.needYouCount', '{{count}} items need you', {
        count,
        defaultValue_one: '{{count}} item needs you'
      })}
    >
      <Text style={styles.badgeText}>{count}</Text>
    </View>
  )
}

/** A bot's new Up next suggestions, in the fold's muted count style, as the desktop's lightbulb. */
export function MobileBotUpNextCount({ count }: { count: number }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View
      style={styles.upNext}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('bots.upNext.newInUpNext', '{{count}} new in Suggestions', { count })}
    >
      <Lightbulb size={12} color={colors.textMuted} />
      <Text style={styles.count}>{count}</Text>
    </View>
  )
}

// One digit sits in a circle; more digits widen the pill and large text makes it taller.
const BADGE_SIZE = 18

const stylesSheet = themedStyleSheet((colors) => ({
  status: {
    position: 'absolute',
    right: -5,
    bottom: -5,
    borderRadius: 12,
    backgroundColor: colors.bgBase,
    padding: 1
  },
  count: { ...type.meta, color: colors.textMuted },
  upNext: { flexDirection: 'row', alignItems: 'center', gap: spacing.xxs },
  badge: {
    minWidth: BADGE_SIZE,
    minHeight: BADGE_SIZE,
    paddingHorizontal: spacing.xs,
    paddingVertical: spacing.xxs,
    borderRadius: radii.pill,
    backgroundColor: colors.agentQuestion,
    alignItems: 'center',
    justifyContent: 'center'
  },
  badgeText: { ...type.badge, color: colors.onAgentQuestion, fontVariant: ['tabular-nums'] }
}))
