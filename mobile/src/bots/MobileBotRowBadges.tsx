import type { ReactNode } from 'react'
import { Gauge, Lightbulb } from 'lucide-react-native'
import type { BotRowStatus } from '../../../src/shared/bots/bot-row-status'
import type { WorktreeStatus } from '../../../src/shared/worktree/row-display/worktree-status-rollup'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { CountBadge } from '../ui/components/Badge'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { cn, View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import type { MobileBotAvatarSource } from './host-bot-row-facts'
import { MobileBotAvatar } from './MobileBotAvatar'

/** A bot's picture (32, or Paper's 40 list leading) with its status at the corner, or the amber gauge on a usage limit. */
export function MobileBotRowAvatar({
  avatar,
  dot,
  stopped = false,
  surface,
  size = 32
}: {
  avatar: MobileBotAvatarSource
  dot: BotRowStatus | null
  stopped?: boolean
  surface?: string
  size?: 32 | 40
}) {
  const colors = useUiColors()
  return (
    <>
      <MobileBotAvatar avatar={avatar} size={size} />
      {stopped ? (
        <StatusRing surface={surface}>
          <Gauge size={STATUS_MARK} color={colors.warning} strokeWidth={1.5} />
        </StatusRing>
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
  return dot && dot !== 'active' && dot !== 'done' ? (
    <StatusRing surface={surface}>
      <AgentSpinner status={dot} />
    </StatusRing>
  ) : null
}

/** What needs you, as one badge wherever it's counted: rows, the folded Bots header, the Items tab. */
export function MobileBotNeedsYouCount({ count }: { count: number }) {
  const t = useMobileTranslation()
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('bots.items.needYouCount', '{{count}} items need you', {
        count,
        defaultValue_one: '{{count}} item needs you'
      })}
    >
      <CountBadge count={count} tone="warning" />
    </View>
  )
}

/** A bot's new Up next suggestions, in the fold's muted count style, as the desktop's lightbulb. */
export function MobileBotUpNextCount({ count }: { count: number }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  return (
    <View
      className="flex-row items-center gap-0.5"
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('bots.upNext.newInUpNext', '{{count}} new in Suggestions', { count })}
    >
      <Icon icon={Lightbulb} size={16} color={colors.mutedForeground} />
      <Text variant="caption" tone="muted">
        {count}
      </Text>
    </View>
  )
}

// The agent status slot at the avatar's corner, cut out of its surface by Paper's 2 pt ring.
function StatusRing({ surface, children }: { surface?: string; children: ReactNode }) {
  return (
    <View
      className={cn('absolute -right-1 -bottom-1 rounded-full p-0.5', !surface && 'bg-background')}
      style={surface ? { backgroundColor: surface } : undefined}
    >
      {children}
    </View>
  )
}

// AgentSpinner's own slot, so the usage-limit gauge sits where the status would.
const STATUS_MARK = 12
