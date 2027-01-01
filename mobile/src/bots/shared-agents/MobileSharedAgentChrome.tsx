// The top of a shared agent's page and the line it shows while its owner's computer is away.
import { Text, View } from 'react-native'
import { ChevronLeft, CloudOff, Lock } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { SharedAgentPage } from './use-shared-agent-page'
import type { SharedBotHostView } from '#shared/bots/shared-with-me/shared-bot-hosts'
import type { BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import { sharedAgentOwnerLeavingText } from './phone-shared-agent-failures'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileBotAvatar } from '../avatars/MobileBotAvatar'
import { StatusDot } from '../../components/feedback/StatusDot'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'

export function MobileSharedAgentNavBar({
  name,
  avatar,
  subtitle,
  onBack,
  trailing,
  link
}: {
  name: string
  /** Null while nothing says who it is. */
  avatar: MobileBotAvatarSource | null
  subtitle?: string
  onBack: () => void
  trailing?: React.ReactNode
  /** The dot beside the subtitle: whether the agent's host is reachable now. */
  link?: ConnectionState
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <NavBar
      leading={
        <NavBarButton
          icon={ChevronLeft}
          accessibilityLabel={t('bots.shared.back', 'Back to bots')}
          onPress={onBack}
        />
      }
      trailing={trailing}
      center={
        <View style={styles.center}>
          <View style={styles.titleRow}>
            {avatar ? <MobileBotAvatar avatar={avatar} size={20} /> : null}
            <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
              {name}
            </Text>
          </View>
          {subtitle ? (
            <View style={styles.titleRow}>
              {link ? <StatusDot state={link} /> : null}
              <Text style={styles.subtitle} numberOfLines={1}>
                {subtitle}
              </Text>
            </View>
          ) : null}
        </View>
      }
    />
  )
}

/** What the agent's pages say while its owner's computer is away: that messages wait only when the
 *  view says it holds them (the held-send switch applies there). */
export function sharedAgentOfflineText(
  t: ReturnType<typeof useMobileTranslation>,
  view: Pick<SharedBotHostView, 'ownerName' | 'holds'>
): string {
  return view.holds
    ? t(
        'bots.shared.offline',
        '{{owner}}’s computer is offline. Messages wait and send when it’s back.',
        { owner: view.ownerName }
      )
    : t('bots.shared.reconnecting', 'Reconnecting to {{owner}}’s computer…', {
        owner: view.ownerName
      })
}

/** Said on the agent's page while its owner's computer is away. */
export function MobileSharedAgentOfflineLine({
  view
}: {
  view: Pick<SharedBotHostView, 'ownerName' | 'holds'>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View style={styles.offline}>
      <CloudOff size={15} color={colors.textMuted} />
      <Text style={styles.offlineText}>{sharedAgentOfflineText(t, view)}</Text>
    </View>
  )
}

/** Said there while its host refuses calls because its owner left the team. */
export function MobileSharedAgentOwnerLeavingLine({ ownerLeft }: { ownerLeft: BotOwnerLeft }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  return (
    <View style={styles.offline}>
      <Lock size={15} color={colors.textMuted} />
      <Text style={styles.offlineText}>{sharedAgentOwnerLeavingText(t, ownerLeft)}</Text>
    </View>
  )
}

/** Before the phone has read its shared agents, and once this one is no longer shared with it. */
export function MobileSharedAgentUnavailable({
  page,
  name,
  onBack
}: {
  page: Exclude<SharedAgentPage, { kind: 'agent' }>
  /** What the row it was opened from called it, until the page has read it. */
  name?: string
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const insets = useSafeAreaInsets()
  const last = page.kind === 'removed' ? page.last : null
  const ownerLeft = page.kind === 'removed' ? page.ownerLeft : undefined
  const botName = last?.botName ?? ownerLeft?.bot
  const title = botName ?? name ?? ''
  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <MobileSharedAgentNavBar
        name={title}
        avatar={
          title
            ? mobileBotAvatarSource(
                page.kind === 'removed' && page.bot
                  ? page.bot
                  : { id: last?.botId, name: title, avatar: null }
              )
            : null
        }
        onBack={onBack}
      />
      {page.kind === 'loading' ? (
        <MobileStateView loading title={t('common.loading', 'Loading…')} />
      ) : (
        <MobileStateView
          icon={Lock}
          title={
            botName
              ? t('bots.shared.removedTitle', 'You no longer have access to {{name}}', {
                  name: botName
                })
              : t('bots.shared.removedTitleUnnamed', 'You no longer have access to this bot')
          }
          message={
            ownerLeft
              ? t('bots.shared.removedOwnerLeft', '{{owner}} is no longer on {{team}}.', ownerLeft)
              : last
                ? t('bots.shared.removedBody', '{{owner}} stopped sharing it with you.', {
                    owner: last.ownerName
                  })
                : undefined
          }
          action={{ label: t('bots.shared.backToBots', 'Back to bots'), onPress: onBack }}
        />
      )}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  center: { alignItems: 'center' },
  back: { flexDirection: 'row', alignItems: 'center', marginLeft: -spacing.xs },
  backText: { fontSize: 17, color: colors.accentBlue },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  title: { fontSize: 16, fontWeight: '600', color: colors.textPrimary },
  subtitle: { fontSize: typography.metaSize, color: colors.textSecondary },
  offline: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm
  },
  offlineText: { flex: 1, fontSize: typography.metaSize, color: colors.textSecondary }
}))
