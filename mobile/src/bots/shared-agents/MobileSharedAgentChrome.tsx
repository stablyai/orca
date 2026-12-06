// The top of a shared agent's page and the line it shows while its owner's computer is away.
import { ChevronLeft, CloudOff, Lock } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { SharedAgentPage } from './use-shared-agent-page'
import type { SharedBotHostView } from '../../../../src/shared/bots/shared-bot-hosts'
import { NavBar } from '../../components/nav-bar/NavBar'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { EmptyState } from '../../ui/components/EmptyState'
import { IconButton } from '../../ui/components/IconButton'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { Pressable, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { MobileBotAvatar } from '../MobileBotAvatar'
import { StatusDot } from '../../components/feedback/StatusDot'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { MobileBotAvatarSource } from '../host-bot-row-facts'

export function MobileSharedAgentNavBar({
  name,
  avatar,
  subtitle,
  onBack,
  labeledBack = false,
  trailing,
  link
}: {
  name: string
  avatar: MobileBotAvatarSource
  subtitle?: string
  onBack: () => void
  /** "‹ Bots", where Back returns to the list; a chat's Back is the bare chevron. */
  labeledBack?: boolean
  trailing?: React.ReactNode
  /** The dot beside the subtitle: whether the agent's host is reachable now. */
  link?: ConnectionState
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  return (
    <NavBar
      leading={
        labeledBack ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('bots.shared.back', 'Back to bots')}
            hitSlop={8}
            onPress={() => onBack()}
            className="-ml-1 flex-row items-center"
          >
            <Icon icon={ChevronLeft} size={24} color={colors.brandText} />
            <Text tone="brand">{t('bots.shared.backLabel', 'Bots')}</Text>
          </Pressable>
        ) : (
          <IconButton
            icon={ChevronLeft}
            accessibilityLabel={t('bots.shared.back', 'Back to bots')}
            onPress={() => onBack()}
          />
        )
      }
      trailing={trailing}
      center={
        <View className="items-center">
          <View className="flex-row items-center gap-1">
            <MobileBotAvatar avatar={avatar} size={20} />
            <Text variant="headline" numberOfLines={1} accessibilityRole="header">
              {name}
            </Text>
          </View>
          {subtitle ? (
            <View className="flex-row items-center gap-1">
              {link ? <StatusDot state={link} /> : null}
              <Text variant="caption" tone="muted" numberOfLines={1}>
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
  const colors = useUiColors()
  return (
    <View className="flex-row items-start gap-2 px-4 py-2">
      <Icon icon={CloudOff} size={16} color={colors.mutedForeground} />
      <Text variant="caption" tone="muted" className="flex-1">
        {sharedAgentOfflineText(t, view)}
      </Text>
    </View>
  )
}

/** Before the phone has read its shared agents, and once this one is no longer shared with it. */
export function MobileSharedAgentUnavailable({
  page,
  onBack
}: {
  page: Exclude<SharedAgentPage, { kind: 'agent' }>
  onBack: () => void
}) {
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const last = page.kind === 'removed' ? page.last : null
  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      {last ? (
        <MobileSharedAgentNavBar
          name={last.botName}
          labeledBack
          avatar={mobileBotAvatarSource(
            page.kind === 'removed' && page.bot
              ? page.bot
              : { id: last.botId, name: last.botName, avatar: null }
          )}
          onBack={onBack}
        />
      ) : null}
      {page.kind === 'loading' ? (
        <View className="flex-1 items-center justify-center p-6">
          <Spinner label={t('common.loading', 'Loading…')} />
        </View>
      ) : (
        <EmptyState
          icon={Lock}
          title={
            last
              ? t('bots.shared.removedTitle', 'You no longer have access to {{name}}', {
                  name: last.botName
                })
              : t('bots.shared.removedTitleUnnamed', 'You no longer have access to this bot')
          }
          body={
            last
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
