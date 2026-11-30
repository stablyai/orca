import { botCodedText } from '../../../src/shared/bots/bot-failure-copy'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { ArrowUpRight, X } from 'lucide-react-native'
import {
  suggestionLinkLabel,
  type BotUpNext,
  type Suggestion
} from '../../../src/shared/bots/bot-look-around'
import { LIST_LEADING_INSET, ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { SwipeRowActions } from '../components/list/SwipeRowActions'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { openExternalLink } from '../platform/external-links/external-link'
import { SettingsNote } from '../settings/settings-screen-frame'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { lookedText } from './bot-up-next-copy'
import { MobileConnectorSourceIcon } from './MobileConnectorSourceIcon'

export type UpNextActions = {
  /** Null while no chat shows to put the request in. */
  start: ((suggestionId: string) => void) | null
  dismiss: (suggestionId: string) => void
  /** Off while one runs or the host is offline. */
  busy: boolean
  /** The suggestion whose Start is on its way to the host. */
  starting?: string | null
  /** Dismissed here, before the host's next read drops them. */
  dismissed?: readonly string[]
}

function UpNextRow({ item, actions }: { item: Suggestion; actions: UpNextActions }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(upNextStylesSheet)
  const { link, source } = item
  const start = actions.start
  const linkLabel = link ? suggestionLinkLabel(link) : null
  const dismissLabel = t('bots.upNext.dismissTitle', 'Dismiss {{title}}', { title: item.title })
  const openLabel = linkLabel
    ? t('bots.upNext.openSource', 'Open {{source}}', { source: linkLabel })
    : null
  return (
    <SwipeRowActions
      enabled={!actions.busy}
      trailing={{
        label: t('bots.upNext.dismiss', 'Dismiss'),
        accessibilityLabel: dismissLabel,
        icon: X,
        background: colors.statusRed,
        foreground: colors.onStatusRed,
        onPress: () => actions.dismiss(item.id)
      }}
    >
      {(guardPress, guardDragRelease) => (
        <ListRow
          title={item.title}
          emphasis="content"
          subtitle={item.why}
          leading={source ? <MobileConnectorSourceIcon source={source} /> : <View />}
          leadingAlign="firstLine"
          accessory={
            actions.starting === item.id ? (
              <ActivityIndicator size="small" color={colors.textMuted} />
            ) : link && linkLabel ? (
              // On the title's line, so a row stays title + two lines.
              <Pressable
                style={({ pressed }) => [styles.link, pressed && pressedStyle]}
                hitSlop={{ top: spacing.sm, bottom: spacing.sm, left: spacing.sm, right: 0 }}
                onPress={guardDragRelease(() => openExternalLink(link))}
                accessibilityRole="link"
                accessibilityLabel={openLabel ?? undefined}
              >
                <Text style={styles.linkText} numberOfLines={1}>
                  {linkLabel}
                </Text>
                <ArrowUpRight size={12} color={colors.textMuted} />
              </Pressable>
            ) : undefined
          }
          busy={actions.busy}
          onPress={start ? guardPress(() => start(item.id)) : undefined}
          accessible
          accessibilityLabel={`${item.title}, ${item.why}${linkLabel ? `, ${linkLabel}` : ''}`}
          // A screen reader can't swipe, and the row's press hides the link inside it.
          accessibilityActions={[
            { name: 'dismiss', label: dismissLabel },
            ...(openLabel ? [{ name: 'openSource', label: openLabel }] : [])
          ]}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'dismiss') {
              actions.dismiss(item.id)
            } else if (event.nativeEvent.actionName === 'openSource' && link) {
              openExternalLink(link)
            }
          }}
        />
      )}
    </SwipeRowActions>
  )
}

/** The desktop's Up next, above the bot's Activity: what its last look suggests. A tap starts one in
 *  chat; a left swipe dismisses it. */
export function MobileBotUpNext({
  botName,
  upNext,
  actions
}: {
  botName: string
  upNext: BotUpNext
  actions: UpNextActions
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const { state } = upNext
  const items = upNext.items.filter((item) => !actions.dismissed?.includes(item.id))
  return (
    <View>
      <SectionHeader
        title={t('bots.upNext.title', 'Suggestions')}
        trailing={
          state.running
            ? t('bots.upNext.looking', 'Looking around…')
            : state.lastLookedAt
              ? lookedText(state.lastLookedAt, t, intlLocale)
              : ''
        }
      />
      {items.length > 0 ? (
        <ListGroup separatorInset={LIST_LEADING_INSET}>
          {items.map((item) => (
            <UpNextRow key={item.id} item={item} actions={actions} />
          ))}
        </ListGroup>
      ) : state.running ? null : (
        <SettingsNote>
          {state.lastLookedAt
            ? t('bots.upNext.empty', 'No suggestions from the last look.')
            : t(
                'bots.upNext.notYet',
                '{{name}} hasn’t looked around yet. Look now in Settings, or it looks on its own a few times a day.',
                { name: botName }
              )}
        </SettingsNote>
      )}
      {state.error && !state.running ? (
        <SettingsNote>{botCodedText(state.error, state.failure, t)}</SettingsNote>
      ) : null}
    </View>
  )
}

const upNextStylesSheet = themedStyleSheet((colors) => ({
  // Top-aligned on the title's 20 pt line; the row centres everything else.
  link: {
    alignSelf: 'flex-start',
    height: type.rowTitle.lineHeight,
    maxWidth: 140,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2
  },
  linkText: { ...type.meta, color: colors.textMuted, flexShrink: 1 }
}))
