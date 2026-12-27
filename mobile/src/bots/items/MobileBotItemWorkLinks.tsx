// An item's PRs and issues as the phone shows them where its question is read: a line of links under its
// Needs you card's question and on its question card, and the refs in Activity's linked lines. Underlined
// text, never a pill, so none reads as an answer. A tap opens the browser.
import {
  Platform,
  Pressable,
  Text,
  View,
  type PressableProps,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import type { BotItemLinkView } from '../../../../src/shared/bots/items/bot-items'
import {
  BOT_ITEM_WORK_LINKS_SHOWN,
  botItemLinkedRef,
  botItemWorkLinks
} from '../../../../src/shared/bots/items/bot-item-work-links'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { openExternalLink } from '../../platform/external-links/external-link'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { gitHubStateLine, gitHubStateWord, MobileBotItemGitHubIcon } from './MobileBotItemLinkRow'
import { styles as activityStyles } from './mobile-bot-item-activity-styles'

/** react-native-web leaves Enter on a link role to the browser, which clicks only a real anchor. */
function webLinkKeys(open: () => void): Pick<PressableProps, 'onKeyDown'> | null {
  return Platform.OS === 'web'
    ? {
        onKeyDown: (event) => {
          if (event.nativeEvent.key === 'Enter') {
            event.preventDefault()
            open()
          }
        }
      }
    : null
}

export function MobileBotItemWorkLinks({
  links,
  style
}: {
  links: readonly BotItemLinkView[]
  style?: StyleProp<ViewStyle>
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const rows = botItemWorkLinks(links)
  if (rows.length === 0) {
    return null
  }
  const rest = rows.length - BOT_ITEM_WORK_LINKS_SHOWN
  return (
    <View style={[styles.links, style]}>
      {rows.slice(0, BOT_ITEM_WORK_LINKS_SHOWN).map((row) => (
        <Pressable
          key={row.key}
          accessibilityRole="link"
          accessibilityLabel={[row.title, gitHubStateLine(row, t)].filter(Boolean).join(', ')}
          onPress={() => openExternalLink(row.url)}
          {...webLinkKeys(() => void openExternalLink(row.url))}
          style={({ pressed }) => [styles.link, pressed && pressedStyle]}
        >
          <View style={styles.icon}>
            <MobileBotItemGitHubIcon row={row} />
          </View>
          <View style={styles.ref}>
            {/* A long repo name gives way, never its number or state. */}
            <Text style={[styles.name, styles.repo]} numberOfLines={1}>
              {row.repo}
            </Text>
            <Text style={styles.name}>#{row.number}</Text>
          </View>
          {row.state ? <Text style={styles.state}>{gitHubStateWord(row, t)}</Text> : null}
        </Pressable>
      ))}
      {/* The item page's Links section lists them all. */}
      {rest > 0 ? <Text style={styles.state}>+{rest}</Text> : null}
    </View>
  )
}

// Where a linked event's refs go in its translated sentence.
const LINKS_SLOT = '\u0000'

/** "<actor> linked owner/repo#n (Open), …": each web ref opens on tap. */
export function MobileBotItemLinkedLine({
  by,
  links,
  itemLinks
}: {
  by: string
  /** The event's stored `kind:ref` words. */
  links: readonly string[]
  itemLinks: readonly BotItemLinkView[]
}) {
  const styles = useThemedStyles(activityStyles)
  const t = useMobileTranslation()
  const rows = botItemWorkLinks(itemLinks)
  const [before = '', after = ''] = t('bots.items.activity.linked', 'linked {{links}}', {
    links: LINKS_SLOT
  }).split(LINKS_SLOT)
  return (
    <Text style={styles.line}>
      <Text style={styles.actor}>{by}</Text> {before}
      {links.map((link, index) => {
        const { text, url, row } = botItemLinkedRef(link, rows)
        return (
          // A ref is linked once per event, so its words key it.
          <Text key={link}>
            {index > 0 ? ', ' : null}
            {url ? (
              <Text
                style={styles.link}
                accessibilityRole="link"
                onPress={() => openExternalLink(url)}
                {...webLinkKeys(() => void openExternalLink(url))}
              >
                {text}
              </Text>
            ) : (
              text
            )}
            {row?.state ? ` (${gitHubStateWord(row, t)})` : null}
          </Text>
        )
      })}
      {after}
    </Text>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  links: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.lg },
  // A tall touch box around small text: the web build has no hitSlop.
  link: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: 32,
    maxWidth: '100%'
  },
  icon: { flexShrink: 0 },
  ref: { flexDirection: 'row', flexShrink: 1 },
  // As Markdown draws a link on the phone: the text's colour over a muted underline.
  name: {
    ...type.footnote,
    color: colors.textPrimary,
    textDecorationLine: 'underline',
    textDecorationColor: colors.textMuted
  },
  repo: { flexShrink: 1 },
  state: { ...type.footnote, color: colors.textMuted }
}))
